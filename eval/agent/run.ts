import { readFile, writeFile } from "node:fs/promises";
import { type TraceStep, TurnResult } from "@museum/api-contract";
import { percentile } from "@museum/knowledge";
import { z } from "zod";
import { judge, Scenario, toolUses, type Verdict } from "./checks.ts";

const API = process.env.AGENT_API ?? "http://localhost:4300/api";
const ROBOT = process.env.AGENT_ROBOT ?? "guide-2";
const BUSY_RETRIES = 4;
const BUSY_WAIT_MS = 20_000;
const here = new URL("./", import.meta.url);

interface TurnRecord {
  ms: number;
  tokens: number;
  modelCalls: number;
  models: string[];
}

interface ScenarioResult extends Verdict {
  id: string;
  category: string;
  turns: string[];
  reply: string;
  tools: string[];
  records: TurnRecord[];
  error: string | null;
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

async function post(path: string, body: unknown) {
  const response = await fetch(`${API}${path}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  return { status: response.status, body: (await response.json()) as unknown };
}

async function say(conversation: string, text: string): Promise<TurnResult> {
  for (let attempt = 0; ; attempt++) {
    const { status, body } = await post(`/conversations/${conversation}/messages`, { text });
    if (status === 200) return TurnResult.parse(body);
    if (status === 429 && attempt < BUSY_RETRIES) {
      await sleep(BUSY_WAIT_MS);
      continue;
    }
    throw new Error(`turn failed with ${status}: ${JSON.stringify(body)}`);
  }
}

function record(steps: readonly TraceStep[], ms: number): TurnRecord {
  const models = steps.flatMap((s) => (s.type === "model" ? [s] : []));
  return {
    ms,
    tokens: models.reduce((sum, s) => sum + s.promptTokens + s.completionTokens, 0),
    modelCalls: models.length,
    models: models.map((s) => s.model),
  };
}

async function run(scenario: Scenario): Promise<ScenarioResult> {
  const base = { id: scenario.id, category: scenario.category, turns: scenario.turns };
  const steps: TraceStep[] = [];
  const records: TurnRecord[] = [];
  let reply = "";
  try {
    const started = await post("/conversations", { robotId: ROBOT });
    const { id } = z.object({ id: z.string() }).parse(started.body);
    for (const text of scenario.turns) {
      const t = performance.now();
      const turn = await say(id, text);
      records.push(record(turn.steps, performance.now() - t));
      steps.push(...turn.steps);
      reply = turn.reply;
    }
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return {
      ...base,
      reply,
      tools: [],
      records,
      error: message,
      passed: false,
      wrongTool: false,
      failures: [message],
    };
  }
  const uses = toolUses(steps);
  return {
    ...base,
    reply,
    tools: uses.map((u) => `${u.name}${u.ok ? "" : " (failed)"}`),
    records,
    error: null,
    ...judge(scenario, uses, reply),
  };
}

const scenarios = z
  .array(Scenario)
  .parse(JSON.parse(await readFile(new URL("scenarios.json", here), "utf8")));
const only = process.argv[2];
const selected = only ? scenarios.filter((s) => s.id.startsWith(only)) : scenarios;

const results: ScenarioResult[] = [];
for (const scenario of selected) {
  const result = await run(scenario);
  results.push(result);
  process.stdout.write(
    `${result.passed ? "PASS" : "FAIL"} ${result.id} ${result.failures.join("; ")}\n`,
  );
}

const pct = (n: number, d: number) => (d === 0 ? "-" : `${((n / d) * 100).toFixed(1)}%`);
const turns = results.flatMap((r) => r.records);
const latencies = turns.map((t) => t.ms);
const allModels = turns.flatMap((t) => t.models);
const modelShare = [...new Set(allModels)]
  .map((m) => `${m} ${pct(allModels.filter((x) => x === m).length, allModels.length)}`)
  .join(", ");
const categories = [...new Set(results.map((r) => r.category))];
const passed = results.filter((r) => r.passed).length;
const wrong = results.filter((r) => r.wrongTool).length;
const errored = results.filter((r) => r.error !== null).length;
const mean = (values: number[]) =>
  values.length === 0 ? 0 : values.reduce((a, b) => a + b, 0) / values.length;

const report = `# Agent evaluation

${results.length} scripted visitor scenarios run end to end against the live API (robot \`${ROBOT}\`, simulated museum). Each scenario starts a new conversation; follow-up scenarios send several turns. A scenario passes when the agent calls the tools it needs with the right arguments, avoids actions it should not take (movement, staff calls) and its final reply contains the expected facts.

| | Result |
| --- | --- |
| Task success | ${pct(passed, results.length)} (${passed}/${results.length}) |
| Wrong-tool rate | ${pct(wrong, results.length)} (${wrong}/${results.length}) |
| Errors | ${errored} |
| Turn latency p50 / p95 | ${(percentile(latencies, 50) / 1000).toFixed(1)} s / ${(percentile(latencies, 95) / 1000).toFixed(1)} s |
| Model calls per turn | ${mean(turns.map((t) => t.modelCalls)).toFixed(2)} |
| Tokens per turn | ${Math.round(mean(turns.map((t) => t.tokens)))} |
| Models used | ${modelShare} |

## By category

| Category | Scenarios | Success | Wrong tool |
| --- | --- | --- | --- |
${categories
  .map((category) => {
    const group = results.filter((r) => r.category === category);
    return `| ${category} | ${group.length} | ${pct(group.filter((r) => r.passed).length, group.length)} | ${pct(group.filter((r) => r.wrongTool).length, group.length)} |`;
  })
  .join("\n")}

## Failures

${
  results
    .filter((r) => !r.passed)
    .map(
      (r) =>
        `- **${r.id}** (${r.category}) ${r.turns.map((t) => `“${t}”`).join(" → ")}\n  - ${r.failures.join("; ")}\n  - tools: ${r.tools.join(", ") || "none"}\n  - reply: ${r.reply || "none"}`,
    )
    .join("\n") || "None."
}
`;

if (!only) {
  await writeFile(new URL("results.md", here), report);
  await writeFile(new URL("results.json", here), `${JSON.stringify(results, null, 2)}\n`);
}
process.stdout.write(`\n${report}`);
