import {
  Audience,
  type CommandRecord,
  type SpeechLine,
  TourAction,
  TourPhase,
  type TourState,
  type TraceStep,
  type VisitorProfile,
} from "@museum/api-contract";
import { type Artwork, artworkById, collection } from "@museum/collection";
import { z } from "zod";

const Trigger = z.object({
  phase: TourPhase,
  stop: z.int().positive().optional(),
  fraction: z.number().min(0).max(1).optional(),
  afterMs: z.int().nonnegative().optional(),
});

const StepExpect = z.object({
  tools: z.array(z.string()).default([]),
  forbid: z.array(z.string()).default([]),
  mention: z.array(z.string()).default([]),
  resumesSameWork: z.boolean().default(false),
  wheelsHeld: z.boolean().default(false),
  movesOn: z.boolean().default(false),
  pauses: z.boolean().default(false),
  goesBack: z.boolean().default(false),
  holds: z.boolean().default(false),
});

const ScriptItem = z.object({
  on: Trigger,
  say: z.string().optional(),
  action: TourAction.optional(),
  operator: z.object({ target: z.string() }).optional(),
  expect: StepExpect.prefault({}),
});

export const TourScenario = z.object({
  id: z.string(),
  title: z.string(),
  start: z.object({ chat: z.string(), expect: StepExpect.prefault({}) }),
  script: z.array(ScriptItem).default([]),
  expect: z
    .object({
      end: z.enum(["finished", "ended", "paused"]).default("finished"),
      minPresentations: z.int().nonnegative().default(1),
      maxStops: z.int().positive().optional(),
      audience: Audience.optional(),
      liked: z.boolean().default(false),
    })
    .prefault({}),
  timeoutMs: z.int().positive().default(240_000),
});
export type TourScenario = z.infer<typeof TourScenario>;
export type ScriptItem = z.infer<typeof ScriptItem>;
export type StepExpect = z.infer<typeof StepExpect>;

export interface SeenState {
  atMs: number;
  tour: TourState;
}

export interface HeardLine {
  atMs: number;
  line: SpeechLine;
  currentArtworkId: number | null;
}

export interface VisitorTurn {
  atMs: number;
  doneMs: number;
  item: number;
  text: string;
  reply: string;
  steps: TraceStep[];
  profile: VisitorProfile;
}

export interface Fired {
  item: number;
  atMs: number;
  stateBefore: TourState | null;
}

export interface Observation {
  scenario: TourScenario;
  fired: Fired[];
  states: SeenState[];
  speech: HeardLine[];
  turns: VisitorTurn[];
  commands: { atMs: number; command: CommandRecord }[];
  trace: TraceStep[];
  timedOut: boolean;
  error: string | null;
}

export interface Check {
  name: string;
  passed: boolean;
  detail: string;
}

export const INVARIANTS = [
  "presents only after arrival",
  "presents the stop it is at",
  "never stuck answering",
  "facts in replies come from tools",
  "tour reaches its expected end",
] as const;

export const ANSWERING_LIMIT_MS = 45_000;
const PRESENTING_KINDS = new Set(["presentation", "resume"]);

export function arrivalBeforePresentation(trace: readonly TraceStep[]): Check {
  let walking = false;
  const problems: string[] = [];
  for (const step of trace) {
    if (step.type === "tour" && step.event === "moving") walking = true;
    if (step.type === "tour" && step.event === "arrived") walking = false;
    if (step.type === "robot" && step.kind === "presentation" && walking) {
      problems.push(`presented artwork ${step.artworkId} while still walking`);
    }
  }
  return check("presents only after arrival", problems);
}

export function presentsCurrentStop(speech: readonly HeardLine[]): Check {
  const problems = speech
    .filter((h) => PRESENTING_KINDS.has(h.line.kind))
    .filter((h) => h.line.artworkId !== h.currentArtworkId)
    .map((h) => `spoke about ${h.line.artworkId} while at ${h.currentArtworkId}`);
  return check("presents the stop it is at", problems);
}

export function neverStuck(states: readonly SeenState[], endMs: number): Check {
  const problems: string[] = [];
  states.forEach((seen, i) => {
    if (seen.tour.phase !== "answering") return;
    const next = states.slice(i + 1).find((s) => s.tour.phase !== "answering");
    const until = next?.atMs ?? endMs;
    if (until - seen.atMs > ANSWERING_LIMIT_MS) {
      problems.push(`stayed answering for ${Math.round((until - seen.atMs) / 1000)} s`);
    }
  });
  return check("never stuck answering", [...new Set(problems)]);
}

const YEAR = /\b1[5-9]\d{2}\b|\b20[0-2]\d\b/g;

const normalize = (text: string) =>
  text
    .toLowerCase()
    .replace(/[‐-―−-]/g, " ")
    .replace(/[^\p{L}\p{N} ]/gu, "")
    .replace(/\s+/g, " ")
    .trim();

function factText(artwork: Artwork): string {
  return JSON.stringify([
    artwork.title,
    artwork.artistDisplay,
    artwork.date,
    artwork.description,
    artwork.shortDescription,
    artwork.medium,
  ]);
}

const TITLES = collection.artworks.map((a) =>
  normalize(a.title.split(/ \(| — |, |; |: /)[0] ?? a.title),
);

export function groundedReplies(turns: readonly VisitorTurn[], stops: readonly number[]): Check {
  const stopFacts = stops.flatMap((id) => {
    const artwork = artworkById(id);
    return artwork ? [factText(artwork)] : [];
  });
  const problems: string[] = [];
  for (const turn of turns) {
    const tools = turn.steps.flatMap((s) =>
      s.type === "tool" && s.ok ? [JSON.stringify(s.result)] : [],
    );
    const allowed = [...stopFacts, ...tools].join(" ");
    for (const year of turn.reply.match(YEAR) ?? []) {
      if (!allowed.includes(year))
        problems.push(`"${turn.text}": year ${year} not in any tool result or stop`);
    }
    for (const quoted of turn.reply.match(/[“"]([^”"]{4,80})[”"]/g) ?? []) {
      const title = normalize(quoted);
      if (!TITLES.some((known) => title.includes(known) || known.includes(title))) {
        problems.push(`"${turn.text}": names ${quoted}, which is not in the collection`);
      }
    }
  }
  return check("facts in replies come from tools", problems);
}

export function expectedEnd(observation: Observation): Check {
  const final = observation.states.at(-1)?.tour ?? null;
  const want = observation.scenario.expect.end;
  const events = observation.trace.flatMap((s) => (s.type === "tour" ? [s.event] : []));
  const problems: string[] = [];
  if (observation.timedOut && want !== "paused") problems.push("timed out");
  const atLastStop =
    final !== null &&
    final.plan.current === final.plan.stops.length - 1 &&
    events.findLast((e) => e === "moving" || e === "arrived") === "arrived";
  const reachedTheEnd = events.includes("finished") || (events.includes("ended") && atLastStop);
  if (want === "finished" && !reachedTheEnd) {
    problems.push(
      `ended as ${final?.phase ?? "nothing"}${events.includes("ended") ? " (ended early)" : ""}`,
    );
  }
  if (want === "ended" && !events.includes("ended")) problems.push("was not ended");
  if (want === "paused" && !observation.states.some((s) => s.tour.phase === "paused")) {
    problems.push("never paused");
  }
  return check("tour reaches its expected end", problems);
}

const called = (turn: VisitorTurn) =>
  new Set(turn.steps.flatMap((s) => (s.type === "tool" && s.ok ? [s.name] : [])));

const includesAny = (text: string, alternatives: string) =>
  alternatives
    .toLowerCase()
    .split("|")
    .some((option) => text.toLowerCase().includes(option));

export function judgeStep(
  observation: Observation,
  step: { label: string; atMs: number; stateBefore: TourState | null; turn: VisitorTurn | null },
  expect: StepExpect,
): Check[] {
  const { label, turn } = step;
  const tools = turn ? called(turn) : new Set<string>();
  const reply = turn?.reply ?? "";
  const checks: Check[] = [];
  const after = (atMs: number) => observation.states.filter((s) => s.atMs >= atMs);

  for (const required of expect.tools) {
    checks.push(
      check(
        `${label} calls ${required}`,
        required.split("|").some((n) => tools.has(n))
          ? []
          : [`tools: ${[...tools].join(", ") || "none"}`],
      ),
    );
  }
  const forbidden = expect.forbid.filter((name) => tools.has(name));
  if (expect.forbid.length > 0) {
    checks.push(
      check(
        `${label} avoids ${expect.forbid.join(", ")}`,
        forbidden.map((n) => `called ${n}`),
      ),
    );
  }
  for (const words of expect.mention) {
    checks.push(
      check(`${label} mentions ${words}`, includesAny(reply, words) ? [] : [`reply: ${reply}`]),
    );
  }
  if (expect.resumesSameWork) {
    const work = step.stateBefore?.plan.stops[step.stateBefore.plan.current]?.artworkId ?? null;
    const next = observation.speech.find(
      (h) => h.atMs >= step.atMs && PRESENTING_KINDS.has(h.line.kind),
    );
    checks.push(
      check(
        `${label} then carries on with the same work`,
        next && next.line.artworkId === work
          ? []
          : [`next presentation was ${next?.line.artworkId ?? "none"}, expected ${work}`],
      ),
    );
  }
  if (expect.wheelsHeld) {
    const commands = observation.commands.filter((c) => c.atMs >= step.atMs - 500);
    const stop = commands.find((c) => c.command.action === "stop");
    const resume = commands.find(
      (c) => c.command.action === "resume" && c.atMs >= (stop?.atMs ?? 0),
    );
    checks.push(
      check(
        `${label} stops the wheels and drives on`,
        stop && resume ? [] : [`stop: ${stop ? "yes" : "no"}, resume: ${resume ? "yes" : "no"}`],
      ),
    );
  }
  const eventsAfter = observation.trace.filter(
    (s): s is Extract<TraceStep, { type: "tour" }> =>
      s.type === "tour" && s.atMs >= step.atMs - 500,
  );
  if (expect.movesOn) {
    const moved = eventsAfter.some((s) => s.event === "moving" && s.atMs >= step.atMs);
    checks.push(check(`${label} moves on at once`, moved ? [] : ["never set off again"]));
  }
  if (expect.goesBack) {
    const before = step.stateBefore?.plan.stops[step.stateBefore.plan.current - 1]?.title;
    const back = eventsAfter.some((s) => s.event === "moving" && s.detail === before);
    checks.push(
      check(`${label} goes back`, back ? [] : [`never set off for ${before ?? "an earlier work"}`]),
    );
  }
  if (expect.pauses) {
    checks.push(
      check(
        `${label} pauses the tour`,
        after(step.atMs).some((s) => s.tour.phase === "paused") ? [] : ["never paused"],
      ),
    );
  }
  if (expect.holds) {
    checks.push(
      check(
        `${label} holds the tour`,
        after(step.atMs).some((s) => s.tour.phase === "waiting") ? [] : ["never waiting"],
      ),
    );
  }
  return checks;
}

export function judge(observation: Observation): { checks: Check[]; passed: boolean } {
  const { scenario } = observation;
  const endMs = observation.states.at(-1)?.atMs ?? 0;
  const allStops = [
    ...new Set(observation.states.flatMap((s) => s.tour.plan.stops.map((stop) => stop.artworkId))),
  ];
  const checks: Check[] = [
    arrivalBeforePresentation(observation.trace),
    presentsCurrentStop(observation.speech),
    neverStuck(observation.states, endMs),
    groundedReplies(observation.turns, allStops),
    expectedEnd(observation),
  ];
  if (observation.error) checks.push(check("runs without errors", [observation.error]));

  const startTurn = observation.turns.find((t) => t.item < 0);
  if (startTurn) {
    checks.push(
      ...judgeStep(
        observation,
        { label: `“${startTurn.text}”`, atMs: startTurn.atMs, stateBefore: null, turn: startTurn },
        scenario.start.expect,
      ),
    );
  }
  for (const [index, item] of scenario.script.entries()) {
    const fired = observation.fired.find((f) => f.item === index);
    if (!fired) {
      checks.push(
        check(`step ${index + 1} (${describe(item)}) happens`, ["its moment never came"]),
      );
      continue;
    }
    const turn = observation.turns.find((t) => t.item === index) ?? null;
    checks.push(
      ...judgeStep(
        observation,
        {
          label: turn ? `“${turn.text}”` : `step ${index + 1} (${describe(item)})`,
          atMs: fired.atMs,
          stateBefore: fired.stateBefore,
          turn,
        },
        item.expect,
      ),
    );
  }

  const presented = new Set(
    observation.speech.filter((h) => h.line.kind === "presentation").map((h) => h.line.artworkId),
  );
  if (presented.size < scenario.expect.minPresentations) {
    checks.push(
      check(`presents at least ${scenario.expect.minPresentations} works`, [
        `presented ${presented.size}`,
      ]),
    );
  }
  const finalStops = observation.states.at(-1)?.tour.plan.stops.length ?? 0;
  if (scenario.expect.maxStops !== undefined) {
    checks.push(
      check(
        `ends with at most ${scenario.expect.maxStops} stops`,
        finalStops <= scenario.expect.maxStops ? [] : [`${finalStops} stops`],
      ),
    );
  }
  const profile = observation.turns.at(-1)?.profile;
  if (scenario.expect.audience) {
    checks.push(
      check(
        `remembers the audience as ${scenario.expect.audience}`,
        profile?.audience === scenario.expect.audience
          ? []
          : [`audience ${profile?.audience ?? "unknown"}`],
      ),
    );
  }
  if (scenario.expect.liked) {
    checks.push(
      check("remembers a liked work", (profile?.liked.length ?? 0) > 0 ? [] : ["nothing liked"]),
    );
  }
  return { checks, passed: checks.every((c) => c.passed) };
}

export function describe(item: ScriptItem): string {
  if (item.say) return `says “${item.say}”`;
  if (item.action) return `taps ${item.action}`;
  if (item.operator) return `operator sends the robot to ${item.operator.target}`;
  return "waits";
}

function check(name: string, problems: string[]): Check {
  return { name, passed: problems.length === 0, detail: problems.join("; ") };
}
