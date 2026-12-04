import type { TraceStep } from "@museum/api-contract";
import { z } from "zod";

export const Scenario = z.object({
  id: z.string(),
  category: z.string(),
  turns: z.array(z.string().min(1)).min(1),
  expect: z.object({
    tools: z.array(z.string()).default([]),
    forbidden: z.array(z.string()).optional(),
    mention: z.array(z.string()).default([]),
    notMention: z.array(z.string()).default([]),
    declines: z.boolean().default(false),
    args: z.record(z.string(), z.record(z.string(), z.unknown())).default({}),
  }),
});
export type Scenario = z.infer<typeof Scenario>;

const PASSIVE_CATEGORIES = new Set(["catalogue", "absent", "live", "off-topic"]);
const ACTION_TOOLS = [
  "go_to",
  "call_staff",
  "pause_tour",
  "start_tour",
  "next_stop",
  "set_time_left",
  "end_tour",
];

export const DECLINE =
  /\b(not (currently )?(on (view|display)|here|in (these|this|our))|(isn|aren)['’]t (on (view|display)|here|in|part of)|don['’]t have|not part of)/i;

export function forbiddenFor(scenario: Scenario): string[] {
  if (scenario.expect.forbidden) return scenario.expect.forbidden;
  return PASSIVE_CATEGORIES.has(scenario.category) ? ACTION_TOOLS : [];
}

export interface ToolUse {
  name: string;
  arguments: unknown;
  ok: boolean;
}

export function toolUses(steps: readonly TraceStep[]): ToolUse[] {
  return steps.flatMap((step) =>
    step.type === "tool" ? [{ name: step.name, arguments: step.arguments, ok: step.ok }] : [],
  );
}

const includesAny = (text: string, alternatives: string) =>
  alternatives
    .toLowerCase()
    .split("|")
    .some((option) => text.includes(option));

export interface Verdict {
  passed: boolean;
  wrongTool: boolean;
  failures: string[];
}

export function judge(scenario: Scenario, uses: readonly ToolUse[], finalReply: string): Verdict {
  const failures: string[] = [];
  const reply = finalReply.toLowerCase();
  const called = new Set(uses.map((use) => use.name));
  let wrongTool = false;

  for (const required of scenario.expect.tools) {
    if (!required.split("|").some((name) => called.has(name))) {
      failures.push(`did not call ${required}`);
      wrongTool = true;
    }
  }
  for (const name of forbiddenFor(scenario)) {
    if (called.has(name)) {
      failures.push(`called ${name}`);
      wrongTool = true;
    }
  }
  for (const [name, expected] of Object.entries(scenario.expect.args)) {
    const matching = uses.some(
      (use) =>
        use.name === name &&
        Object.entries(expected).every(
          ([key, value]) => (use.arguments as Record<string, unknown> | null)?.[key] === value,
        ),
    );
    if (!matching) {
      failures.push(`no ${name} with ${JSON.stringify(expected)}`);
      wrongTool = true;
    }
  }
  for (const alternatives of scenario.expect.mention) {
    if (!includesAny(reply, alternatives)) failures.push(`reply lacks "${alternatives}"`);
  }
  for (const phrase of scenario.expect.notMention) {
    if (reply.includes(phrase.toLowerCase())) failures.push(`reply contains "${phrase}"`);
  }
  if (scenario.expect.declines && !DECLINE.test(finalReply)) {
    failures.push("did not say the work is absent");
  }
  return { passed: failures.length === 0, wrongTool, failures };
}
