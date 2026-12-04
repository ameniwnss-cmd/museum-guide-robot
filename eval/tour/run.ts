import { readFile, writeFile } from "node:fs/promises";
import {
  Alert,
  ConversationDetail,
  DeviceView,
  LiveMessage,
  type TourState,
  TourState as TourStateSchema,
  TurnResult,
} from "@museum/api-contract";
import { percentile } from "@museum/knowledge";
import { z } from "zod";
import {
  type Check,
  describe,
  INVARIANTS,
  judge,
  type Observation,
  type ScriptItem,
  TourScenario,
} from "./checks.ts";

const API = process.env.TOUR_API ?? "http://localhost:4300/api";
const ROBOT = process.env.TOUR_ROBOT ?? "guide-2";
const DOCK = "robot-bay";
const FAST_SILENCE_LIMIT_MS = 20_000;
const BUSY_RETRIES = 4;
const BUSY_WAIT_MS = 20_000;
const TICK_MS = 100;
const here = new URL("./", import.meta.url);

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

async function staffCookie(): Promise<string> {
  const password = process.env.STAFF_PASSWORD;
  if (!password) throw new Error("Set STAFF_PASSWORD to the staff password before running this");
  const response = await fetch(`${API}/auth/login`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ user: process.env.STAFF_USER ?? "staff", password }),
  });
  if (!response.ok) throw new Error(`staff sign-in failed with ${response.status}`);
  return response.headers.get("set-cookie")?.split(";")[0] ?? "";
}

const cookie = await staffCookie();

async function call(path: string, body?: unknown) {
  const response = await fetch(`${API}${path}`, {
    method: body === undefined ? "GET" : "POST",
    headers: body === undefined ? { cookie } : { cookie, "content-type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return { status: response.status, body: (await response.json().catch(() => null)) as unknown };
}

async function post(path: string, body: unknown = {}) {
  const result = await call(path, body);
  if (result.status >= 300)
    throw new Error(`${path} failed with ${result.status}: ${JSON.stringify(result.body)}`);
  return result.body;
}

async function say(conversation: string, text: string) {
  for (let attempt = 0; ; attempt++) {
    const { status, body } = await call(`/conversations/${conversation}/messages`, { text });
    if (status === 200) return TurnResult.parse(body);
    if (status === 429 && attempt < BUSY_RETRIES) {
      await sleep(BUSY_WAIT_MS);
      continue;
    }
    throw new Error(`turn failed with ${status}: ${JSON.stringify(body)}`);
  }
}

async function robotRoom(): Promise<string | null> {
  const { body } = await call("/devices");
  const robot = z
    .array(DeviceView)
    .parse(body)
    .find((d) => d.id === ROBOT);
  return robot?.kind === "robot" ? robot.place : null;
}

async function clearStaffCalls(): Promise<void> {
  const alerts = z.array(Alert).parse((await call("/alerts?limit=50")).body);
  for (const alert of alerts) {
    if (alert.kind === "staff-call" && alert.resolvedMs === null) {
      await post(`/alerts/${alert.id}/acknowledge`);
    }
  }
}

async function dock(): Promise<void> {
  await clearStaffCalls();
  if ((await robotRoom()) === DOCK) return;
  await post(`/devices/${ROBOT}/commands`, { action: "dock" });
  for (let i = 0; i < 120; i++) {
    await sleep(500);
    if ((await robotRoom()) === DOCK) return;
  }
  throw new Error("the robot did not get back to its dock");
}

type Listener = (message: LiveMessage, atMs: number) => void;
let listener: Listener | null = null;
const socket = new WebSocket(`${API.replace(/^http/, "ws")}/live`);
await new Promise<void>((resolve, reject) => {
  socket.onopen = () => resolve();
  socket.onerror = () => reject(new Error(`cannot open ${API}/live; is the API running?`));
});
socket.onmessage = (event) => {
  const parsed = LiveMessage.safeParse(JSON.parse(String(event.data)));
  if (parsed.success) listener?.(parsed.data, Date.now());
};

interface Metrics {
  durationMs: number;
  modelCalls: number;
  tokens: number;
  presentations: number;
  visitorTurns: number;
}

interface Result {
  run: number;
  id: string;
  title: string;
  passed: boolean;
  checks: Check[];
  metrics: Metrics;
}

function due(
  item: ScriptItem,
  tour: TourState,
  enteredMs: number,
  scheduled: { at: number; ends: number } | null,
  now: number,
) {
  if (tour.phase !== item.on.phase) return false;
  if (item.on.stop !== undefined && tour.plan.current + 1 !== item.on.stop) return false;
  if (item.on.fraction !== undefined) {
    return (
      scheduled !== null && now >= scheduled.at + item.on.fraction * (scheduled.ends - scheduled.at)
    );
  }
  return now >= enteredMs + (item.on.afterMs ?? 0);
}

async function run(scenario: TourScenario): Promise<Result> {
  await dock();
  const observation: Observation = {
    scenario,
    fired: [],
    states: [],
    speech: [],
    turns: [],
    commands: [],
    trace: [],
    timedOut: false,
    error: null,
  };
  const { id } = z
    .object({ id: z.string() })
    .parse(await post("/conversations", { robotId: ROBOT }));
  const startedMs = Date.now();
  let latest: TourState | null = null;
  let key = "";
  let enteredMs = 0;
  let scheduled: { at: number; ends: number } | null = null;

  listener = (message, atMs) => {
    if (message.type === "tour" && message.tour.conversationId === id) {
      const tour = message.tour;
      observation.states.push({ atMs, tour });
      const next = `${tour.phase}:${tour.plan.current}`;
      if (next !== key) {
        key = next;
        enteredMs = atMs;
        scheduled = null;
      }
      if (tour.phaseEndsMs !== null && scheduled === null)
        scheduled = { at: atMs, ends: tour.phaseEndsMs };
      latest = tour;
    } else if (message.type === "speech" && message.line.conversationId === id) {
      const current: TourState | null = latest;
      observation.speech.push({
        atMs,
        line: message.line,
        currentArtworkId: current?.plan.stops[current.plan.current]?.artworkId ?? null,
      });
    } else if (
      message.type === "command" &&
      message.command.deviceId === ROBOT &&
      atMs >= startedMs
    ) {
      observation.commands.push({ atMs, command: message.command });
    }
  };

  const visit = async (item: number, text: string) => {
    const atMs = Date.now();
    const turn = await say(id, text);
    observation.turns.push({
      atMs,
      doneMs: Date.now(),
      item,
      text,
      reply: turn.reply,
      steps: turn.steps,
      profile: turn.profile,
    });
  };

  try {
    await visit(-1, scenario.start.chat);

    const deadline = startedMs + scenario.timeoutMs;
    let next = 0;
    for (;;) {
      await sleep(TICK_MS);
      const now = Date.now();
      const tour = latest as TourState | null;
      const item = scenario.script[next];
      if (tour && item && due(item, tour, enteredMs, scheduled, now)) {
        observation.fired.push({ item: next, atMs: now, stateBefore: TourStateSchema.parse(tour) });
        next++;
        if (item.say) await visit(next - 1, item.say);
        else if (item.action) await post(`/conversations/${id}/tour/${item.action}`);
        else if (item.operator) {
          await post(`/devices/${ROBOT}/commands`, {
            action: "move-to",
            target: item.operator.target,
          });
        }
        continue;
      }
      const scriptDone = next >= scenario.script.length;
      if (tour?.phase === "finished") break;
      if (scenario.expect.end === "paused" && scriptDone && tour?.phase === "paused") {
        await sleep(1000);
        break;
      }
      if (now > deadline) {
        observation.timedOut = true;
        break;
      }
    }
  } catch (error) {
    observation.error = error instanceof Error ? error.message : String(error);
  }

  const endedMs = Date.now();
  const final = latest as TourState | null;
  if (final && final.phase !== "finished") await call(`/conversations/${id}/tour/end`, {});
  await sleep(1500);
  listener = null;
  observation.trace = ConversationDetail.parse((await call(`/conversations/${id}`)).body).steps;

  const slow = observation.states.find(
    (s) =>
      s.tour.phase === "listening" &&
      s.tour.phaseEndsMs !== null &&
      s.tour.phaseEndsMs - s.atMs > FAST_SILENCE_LIMIT_MS,
  );
  if (slow) {
    throw new Error(
      "the API is running with normal tour timings; start it with `npm run api:fast` and the simulator with `npm run sim:fast`",
    );
  }

  const { checks, passed } = judge(observation);
  const models = observation.trace.flatMap((s) => (s.type === "model" ? [s] : []));
  return {
    run: 0,
    id: scenario.id,
    title: scenario.title,
    passed,
    checks,
    metrics: {
      durationMs: endedMs - startedMs,
      modelCalls: models.length,
      tokens: models.reduce((sum, m) => sum + m.promptTokens + m.completionTokens, 0),
      presentations: observation.speech.filter((h) => h.line.kind === "presentation").length,
      visitorTurns: observation.turns.length,
    },
  };
}

const scenarios = z
  .array(TourScenario)
  .parse(JSON.parse(await readFile(new URL("scenarios.json", here), "utf8")));
const args = process.argv.slice(2);
const only = args.find((arg) => !arg.startsWith("--"));
const selected = only ? scenarios.filter((s) => s.id.startsWith(only)) : scenarios;

const RUNS = Number(args.find((arg) => arg.startsWith("--runs="))?.slice(7) ?? 1);
const results: Result[] = [];
for (let round = 1; round <= RUNS; round++)
  for (const scenario of selected) {
    const result = { ...(await run(scenario)), run: round };
    results.push(result);
    const failed = result.checks.filter((c) => !c.passed);
    process.stdout.write(
      `${result.passed ? "PASS" : "FAIL"} run ${round} ${result.id} ${result.title} (${(result.metrics.durationMs / 1000).toFixed(0)} s)${
        failed.length ? `\n  ${failed.map((c) => `${c.name}: ${c.detail}`).join("\n  ")}` : ""
      }\n`,
    );
  }
socket.close();

const pct = (n: number, d: number) => (d === 0 ? "-" : `${((n / d) * 100).toFixed(0)}%`);
const mean = (values: number[]) =>
  values.length === 0 ? 0 : values.reduce((a, b) => a + b, 0) / values.length;
const passed = results.filter((r) => r.passed).length;
const allChecks = results.flatMap((r) => r.checks);
const behaviour = allChecks.filter((c) => !(INVARIANTS as readonly string[]).includes(c.name));
const durations = results.map((r) => r.metrics.durationMs / 1000);

const report = `# Guided tour evaluation

Run on ${new Date().toISOString().slice(0, 10)}. ${selected.length} scripted visitors take real tours end to end, ${RUNS === 1 ? "once each" : `${RUNS} times each (${results.length} tours), because the LLM does not answer the same way every time`}: the live API and its guide agent, the tour director, the simulated robot moving over MQTT, and the LLM on Groq. Each scenario starts from the robot's dock with a fresh conversation, then a script reacts to the live tour, for example asking a question while the robot is walking or interrupting a presentation halfway. Tour timings run faster than in the museum (silence 5 s, speech at 15% of its length, the robot four times faster); nothing else is changed.

| | Result |
| --- | --- |
| Tours that passed every check | ${pct(passed, results.length)} (${passed}/${results.length}) |
| Scenarios that passed every run | ${selected.filter((s) => results.filter((r) => r.id === s.id).every((r) => r.passed)).length}/${selected.length} |
| Behaviour checks passed | ${pct(behaviour.filter((c) => c.passed).length, behaviour.length)} (${behaviour.filter((c) => c.passed).length}/${behaviour.length}) |
| Tour duration p50 / p95 | ${percentile(durations, 50).toFixed(0)} s / ${percentile(durations, 95).toFixed(0)} s |
| Model calls per tour | ${mean(results.map((r) => r.metrics.modelCalls)).toFixed(1)} |
| Tokens per tour | ${Math.round(mean(results.map((r) => r.metrics.tokens)))} |

## Rules every tour must keep

| Rule | Tours that kept it |
| --- | --- |
${INVARIANTS.map((name) => {
  const group = allChecks.filter((c) => c.name === name);
  return `| ${name} | ${group.filter((c) => c.passed).length}/${group.length} |`;
}).join("\n")}

## Scenarios

| Scenario | Runs passed | Checks per run | Time | Model calls | Tokens |
| --- | --- | --- | --- | --- | --- |
${selected
  .map((s) => {
    const runs = results.filter((r) => r.id === s.id);
    const ok = runs.filter((r) => r.passed).length;
    const mark = ok === runs.length ? "" : "**";
    return `| ${s.id} ${s.title} | ${mark}${ok}/${runs.length}${mark} | ${runs[0]?.checks.length ?? 0} | ${mean(runs.map((r) => r.metrics.durationMs / 1000)).toFixed(0)} s | ${mean(runs.map((r) => r.metrics.modelCalls)).toFixed(1)} | ${Math.round(mean(runs.map((r) => r.metrics.tokens)))} |`;
  })
  .join("\n")}

## What each scenario does

${selected
  .map((s) => {
    const start = `says “${s.start.chat}”`;
    const steps = s.script.map(
      (item) =>
        `${item.on.phase}${item.on.stop ? ` at stop ${item.on.stop}` : ""}: ${describe(item)}`,
    );
    return `- **${s.id} ${s.title}**: ${[start, ...steps].join(" → ")}`;
  })
  .join("\n")}

## Failures

${
  results
    .flatMap((r) =>
      r.checks
        .filter((c) => !c.passed)
        .map((c) => `- **${r.id}** (run ${r.run}) ${c.name}: ${c.detail}`),
    )
    .join("\n") || "None."
}
`;

if (!only) {
  await writeFile(new URL("results.md", here), report);
  await writeFile(new URL("results.json", here), `${JSON.stringify(results, null, 2)}\n`);
}
process.stdout.write(`\n${report}`);
process.exit(0);
