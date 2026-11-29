import { readFile, writeFile } from "node:fs/promises";
import {
  CONFIDENT_SCORE,
  Embedder,
  firstHitRank,
  KnowledgeBase,
  percentile,
  Reranker,
  type SearchMode,
  summarizeRanks,
} from "@museum/knowledge";
import postgres from "postgres";
import { z } from "zod";

const GoldCase = z.object({
  id: z.string(),
  category: z.enum(["described", "fact", "vague", "outside"]),
  question: z.string().min(1),
  expected: z.array(z.int()),
});
type GoldCase = z.infer<typeof GoldCase>;

const MODES: SearchMode[] = ["keyword", "vector", "hybrid", "reranked"];
const DEPTH = 10;
const here = new URL("./", import.meta.url);

interface CaseResult {
  id: string;
  category: GoldCase["category"];
  question: string;
  expected: number[];
  ranks: Partial<Record<SearchMode, number | null>>;
  topArtworks: number[];
  topScore: number | null;
  declined: boolean;
}

const gold = z
  .array(GoldCase)
  .parse(JSON.parse(await readFile(new URL("gold.json", here), "utf8")));
const sql = postgres(
  process.env.DATABASE_URL ?? "postgres://museum:change-me@localhost:5434/museum",
  {
    max: 2,
    onnotice: () => {},
  },
);
const [embedder, reranker] = await Promise.all([Embedder.load(), Reranker.load()]);
const knowledge = new KnowledgeBase(sql, embedder, reranker);
await knowledge.search("warm up", { mode: "reranked" });

const results: CaseResult[] = gold.map((c) => ({
  id: c.id,
  category: c.category,
  question: c.question,
  expected: c.expected,
  ranks: {},
  topArtworks: [],
  topScore: null,
  declined: false,
}));
const latency: Record<SearchMode, number[]> = { keyword: [], vector: [], hybrid: [], reranked: [] };

for (const mode of MODES) {
  for (const [i, c] of gold.entries()) {
    const started = performance.now();
    const passages = await knowledge.search(c.question, { mode, limit: DEPTH });
    latency[mode].push(performance.now() - started);
    const result = results[i];
    if (!result) continue;
    const artworks = passages.map((p) => p.artworkId);
    if (c.expected.length > 0) result.ranks[mode] = firstHitRank(artworks, c.expected);
    if (mode === "reranked") {
      result.topArtworks = [...new Set(artworks)].slice(0, 3);
      result.topScore = passages[0]?.score ?? null;
      result.declined = result.topScore === null || result.topScore < CONFIDENT_SCORE;
    }
  }
  process.stdout.write(`${mode} done\n`);
}
await sql.end();

const inCollection = results.filter((r) => r.expected.length > 0);
const outside = results.filter((r) => r.expected.length === 0);
const pct = (value: number) => `${(value * 100).toFixed(1)}%`;
const ms = (value: number) => `${Math.round(value)} ms`;
const count = (category: GoldCase["category"]) =>
  results.filter((r) => r.category === category).length;

const rows = MODES.map((mode) => {
  const s = summarizeRanks(inCollection.map((r) => r.ranks[mode] ?? null));
  const vague = summarizeRanks(
    inCollection.filter((r) => r.category === "vague").map((r) => r.ranks[mode] ?? null),
  );
  return `| ${mode} | ${pct(s.hitAt1)} | ${pct(s.recallAt5)} | ${s.mrrAt10.toFixed(3)} | ${pct(vague.hitAt1)} | ${pct(vague.recallAt5)} | ${ms(percentile(latency[mode], 50))} | ${ms(percentile(latency[mode], 95))} |`;
});

const correctDeclines = outside.filter((r) => r.declined).length;
const declinedPresent = inCollection.filter((r) => r.declined);
const falseDeclines = declinedPresent.length;
const declinedButRanked = declinedPresent.filter((r) => r.ranks.reranked === 1).length;
const declinedVague = declinedPresent.filter((r) => r.category === "vague").length;
const highestAbsent = Math.max(...outside.map((r) => r.topScore ?? Number.NEGATIVE_INFINITY));
const lowestPresent = Math.min(
  ...inCollection
    .filter((r) => r.ranks.reranked === 1)
    .map((r) => r.topScore ?? Number.POSITIVE_INFINITY),
);
const misses = inCollection.filter((r) => r.ranks.reranked !== 1);

const report = `# Retrieval evaluation

${gold.length} questions: ${count("described")} describe a work without naming it, ${count("fact")} ask about a work or artist by name, ${count("vague")} are short, casual visitor phrasings that avoid the catalogue's wording, and ${outside.length} ask about works that are not in these galleries. A question counts as answered when one of its expected works is found; series paintings with shared descriptions accept any work of the series.

The described and fact questions were written while reading the catalogue text, so they share more words with it than real visitors would; the vague column is the better guide to behaviour with the public.

## Finding the right work

| Mode | Hit@1 | Recall@5 | MRR@10 | Hit@1, vague | Recall@5, vague | p50 latency | p95 latency |
| --- | --- | --- | --- | --- | --- | --- | --- |
${rows.join("\n")}

- **keyword**: PostgreSQL full-text search
- **vector**: ${"`bge-small-en-v1.5`"} embeddings in pgvector
- **hybrid**: both, merged with reciprocal rank fusion
- **reranked**: hybrid top 12, re-scored by the ${"`ms-marco-MiniLM-L-6-v2`"} cross-encoder

## Knowing when the answer is not here

With the reranked pipeline, a question is declined when the best passage scores below ${CONFIDENT_SCORE}.

| | Rate |
| --- | --- |
| Questions about absent works correctly declined | ${pct(correctDeclines / outside.length)} (${correctDeclines}/${outside.length}) |
| Questions about present works wrongly declined | ${pct(falseDeclines / inCollection.length)} (${falseDeclines}/${inCollection.length}) |

Of the ${falseDeclines} wrongly declined questions, ${declinedVague} are vague phrasings and ${declinedButRanked} still have the right work ranked first. The cross-encoder orders passages well but gives casual phrasings low absolute scores: a correctly answered question scores as low as ${lowestPresent.toFixed(2)}, while an absent work scores as high as ${highestAbsent.toFixed(2)} when its name appears inside another work's description. No single threshold separates the two, so the agent is not given the score: it reads the passages, each marked with whether the work is on view, and decides.

## Reranked misses at rank 1

| Question | Expected | Rank |
| --- | --- | --- |
${misses.map((r) => `| ${r.question} | ${r.expected.join(", ")} | ${r.ranks.reranked ?? "not found"} |`).join("\n")}
`;

await writeFile(new URL("results.md", here), report);
await writeFile(new URL("results.json", here), `${JSON.stringify(results, null, 2)}\n`);
process.stdout.write(report);
