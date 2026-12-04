import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { z } from "zod";
import { DECLINE, forbiddenFor, judge, Scenario, type ToolUse } from "./checks.ts";

const scenario = (expect: Record<string, unknown>, category = "movement") =>
  Scenario.parse({ id: "x", category, turns: ["q"], expect });

const use = (name: string, args: unknown = {}): ToolUse => ({ name, arguments: args, ok: true });

describe("judge", () => {
  it("passes when a required tool, argument and mention are all present", () => {
    const verdict = judge(
      scenario({
        tools: ["go_to"],
        args: { go_to: { exhibit_id: "the-bedroom" } },
        mention: ["follow|this way"],
      }),
      [use("go_to", { exhibit_id: "the-bedroom" })],
      "Follow me!",
    );
    expect(verdict).toEqual({ passed: true, wrongTool: false, failures: [] });
  });

  it("accepts any of several alternative tools", () => {
    const verdict = judge(
      scenario({ tools: ["search_collection|get_artwork"] }),
      [use("get_artwork")],
      "ok",
    );
    expect(verdict.passed).toBe(true);
  });

  it("flags a missing tool and a wrong argument as tool errors", () => {
    const verdict = judge(
      scenario({ tools: ["start_tour"], args: { go_to: { exhibit_id: "the-bedroom" } } }),
      [use("go_to", { exhibit_id: "grande-jatte" })],
      "ok",
    );
    expect(verdict.wrongTool).toBe(true);
    expect(verdict.failures).toHaveLength(2);
  });

  it("forbids physical actions in passive categories by default", () => {
    const passive = scenario({}, "catalogue");
    expect(forbiddenFor(passive)).toContain("go_to");
    expect(judge(passive, [use("call_staff")], "ok").wrongTool).toBe(true);
  });

  it.each(["They aren’t on view here.", "The Thinker isn’t part of this gallery."])(
    "accepts “%s” as saying the work is absent",
    (reply) => {
      expect(DECLINE.test(reply)).toBe(true);
    },
  );

  it("checks declines and forbidden phrases in the reply", () => {
    const verdict = judge(
      scenario({ declines: true, notMention: ["leonardo"] }),
      [],
      "Leonardo's portrait is in Gallery 241.",
    );
    expect(verdict.failures).toEqual([
      'reply contains "leonardo"',
      "did not say the work is absent",
    ]);
    expect(verdict.wrongTool).toBe(false);
  });
});

describe("DECLINE", () => {
  it.each([
    "The Mona Lisa is not on view in these galleries.",
    "Sorry, it isn’t here.",
    "We don't have that painting.",
    "That work is not currently on display here.",
  ])("recognises %s", (text) => {
    expect(DECLINE.test(text)).toBe(true);
  });

  it("does not fire on a positive answer", () => {
    expect(DECLINE.test("The Bedroom is on view in Gallery 241.")).toBe(false);
  });
});

describe("scenarios.json", () => {
  const scenarios = z
    .array(Scenario)
    .parse(JSON.parse(readFileSync(new URL("./scenarios.json", import.meta.url), "utf8")));

  it("has unique ids and at least fifty scenarios", () => {
    expect(new Set(scenarios.map((s) => s.id)).size).toBe(scenarios.length);
    expect(scenarios.length).toBeGreaterThanOrEqual(50);
  });
});
