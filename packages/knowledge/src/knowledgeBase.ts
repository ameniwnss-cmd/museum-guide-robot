import type postgres from "postgres";
import type { Chunk, ChunkKind } from "./chunks.ts";
import { reciprocalRankFusion, vectorLiteral } from "./fusion.ts";
import type { PassageReranker, TextEmbedder } from "./models.ts";

export type SearchMode = "keyword" | "vector" | "hybrid" | "reranked";

export interface Passage {
  id: string;
  artworkId: number;
  kind: ChunkKind;
  content: string;
  score: number;
}

export interface SearchOptions {
  mode?: SearchMode;
  limit?: number;
  candidates?: number;
}

export interface SyncReport {
  total: number;
  embedded: number;
  removed: number;
}

interface ChunkRow {
  id: string;
  artwork_id: number;
  kind: ChunkKind;
  content: string;
}

const DEFAULT_LIMIT = 5;
const DEFAULT_CANDIDATES = 12;

export const CONFIDENT_SCORE = 0;

export class KnowledgeBase {
  private readonly sql: postgres.Sql;
  private readonly embedder: TextEmbedder;
  private readonly reranker: PassageReranker;

  constructor(sql: postgres.Sql, embedder: TextEmbedder, reranker: PassageReranker) {
    this.sql = sql;
    this.embedder = embedder;
    this.reranker = reranker;
  }

  async sync(chunks: readonly Chunk[]): Promise<SyncReport> {
    const existing = new Map(
      (
        await this.sql<{ id: string; content_hash: string }[]>`
        SELECT id, content_hash FROM knowledge_chunks
      `
      ).map((row) => [row.id, row.content_hash]),
    );
    const stale = chunks.filter((chunk) => existing.get(chunk.id) !== chunk.hash);
    const keep = new Set(chunks.map((chunk) => chunk.id));
    const removed = [...existing.keys()].filter((id) => !keep.has(id));
    const vectors = await this.embedder.embedDocuments(stale.map((chunk) => chunk.content));

    await this.sql.begin(async (tx) => {
      if (removed.length > 0) {
        await tx`DELETE FROM knowledge_chunks WHERE id IN ${tx(removed)}`;
      }
      for (const [i, chunk] of stale.entries()) {
        const embedding = vectorLiteral(vectors[i] ?? []);
        await tx`
          INSERT INTO knowledge_chunks (id, artwork_id, kind, position, content, content_hash, embedding)
          VALUES (${chunk.id}, ${chunk.artworkId}, ${chunk.kind}, ${chunk.position},
                  ${chunk.content}, ${chunk.hash}, ${embedding}::vector)
          ON CONFLICT (id) DO UPDATE SET
            artwork_id = EXCLUDED.artwork_id,
            kind = EXCLUDED.kind,
            position = EXCLUDED.position,
            content = EXCLUDED.content,
            content_hash = EXCLUDED.content_hash,
            embedding = EXCLUDED.embedding
        `;
      }
    });
    return { total: chunks.length, embedded: stale.length, removed: removed.length };
  }

  private async keywordRanking(query: string, limit: number): Promise<string[]> {
    const rows = await this.sql<{ id: string }[]>`
      SELECT id
      FROM knowledge_chunks,
           (SELECT replace(websearch_to_tsquery('english', ${query})::text, '&', '|')::tsquery AS q) AS terms
      WHERE search @@ q
      ORDER BY ts_rank_cd(search, q) DESC, id
      LIMIT ${limit}
    `;
    return rows.map((row) => row.id);
  }

  private async vectorRanking(query: string, limit: number): Promise<string[]> {
    const embedding = vectorLiteral(await this.embedder.embedQuery(query));
    const rows = await this.sql<{ id: string }[]>`
      SELECT id
      FROM knowledge_chunks
      ORDER BY embedding <=> ${embedding}::vector, id
      LIMIT ${limit}
    `;
    return rows.map((row) => row.id);
  }

  private async load(ids: readonly string[]): Promise<Map<string, ChunkRow>> {
    if (ids.length === 0) return new Map();
    const rows = await this.sql<ChunkRow[]>`
      SELECT id, artwork_id, kind, content FROM knowledge_chunks WHERE id IN ${this.sql(ids)}
    `;
    return new Map(rows.map((row) => [row.id, row]));
  }

  private async candidates(
    query: string,
    mode: SearchMode,
    count: number,
  ): Promise<{ id: string; score: number }[]> {
    if (mode === "keyword") {
      return (await this.keywordRanking(query, count)).map((id, i) => ({ id, score: -i }));
    }
    if (mode === "vector") {
      return (await this.vectorRanking(query, count)).map((id, i) => ({ id, score: -i }));
    }
    const [keyword, vector] = await Promise.all([
      this.keywordRanking(query, count),
      this.vectorRanking(query, count),
    ]);
    return reciprocalRankFusion([keyword, vector]).slice(0, count);
  }

  async search(query: string, options: SearchOptions = {}): Promise<Passage[]> {
    const mode = options.mode ?? "reranked";
    const limit = options.limit ?? DEFAULT_LIMIT;
    const ranked = await this.candidates(query, mode, options.candidates ?? DEFAULT_CANDIDATES);
    const rows = await this.load(ranked.map((candidate) => candidate.id));

    const passages = ranked.flatMap(({ id, score }): Passage[] => {
      const row = rows.get(id);
      return row
        ? [{ id, artworkId: row.artwork_id, kind: row.kind, content: row.content, score }]
        : [];
    });
    if (mode !== "reranked") return passages.slice(0, limit);

    const scores = await this.reranker.score(
      query,
      passages.map((passage) => passage.content),
    );
    return passages
      .map((passage, i) => ({ ...passage, score: scores[i] ?? Number.NEGATIVE_INFINITY }))
      .sort((a, b) => b.score - a.score)
      .slice(0, limit);
  }
}
