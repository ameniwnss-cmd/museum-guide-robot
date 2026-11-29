import type { TraceStep } from "@museum/api-contract";
import { describe, expect, it } from "vitest";
import { eventText, storyOf } from "./story.ts";

const told = (...steps: TraceStep[]) =>
  storyOf(steps.map((step, seq) => ({ seq, step }))).map((line) => [line.teller, line.text]);

const tool = (name: string, args: unknown, ok = true, result: unknown = {}): TraceStep => ({
  type: "tool",
  atMs: 2,
  name,
  arguments: args,
  ok,
  result,
  ms: 1,
});

describe("storyOf", () => {
  it("tells what was heard, done and said, and leaves model calls to the details", () => {
    expect(
      told(
        { type: "visitor", atMs: 1, text: "Show me the bedroom" },
        {
          type: "model",
          atMs: 1,
          model: "m",
          ms: 5,
          promptTokens: 1,
          completionTokens: 1,
          reasoning: null,
          toolCalls: [],
        },
        tool("go_to", { exhibit_id: "the-bedroom" }),
        { type: "reply", atMs: 3, text: "Follow me!" },
      ),
    ).toEqual([
      ["visitor", "Show me the bedroom"],
      ["action", expect.stringMatching(/^Set off towards /)],
      ["ami", "Follow me!"],
    ]);
  });

  it("explains a refused action and a model failure in plain words", () => {
    expect(
      told(tool("next_stop", {}, false, "there is no tour in progress"), {
        type: "error",
        atMs: 3,
        message: "every model is rate limited",
      }),
    ).toEqual([
      [
        "problem",
        "Tried to move on to the next stop, but it was refused: there is no tour in progress",
      ],
      ["problem", "The language model was busy (rate limit)"],
    ]);
  });

  it("shows why an action was refused, without the advice meant for the model", () => {
    expect(
      told(tool("next_stop", {}, false, "no tour is in progress. To go on, call go_to")),
    ).toEqual([
      ["problem", "Tried to move on to the next stop, but it was refused: no tour is in progress"],
    ]);
  });

  it("does not claim to have moved on while still on the way", () => {
    expect(told(tool("next_stop", {}, true, { moved: false }))).toEqual([
      ["action", "Kept walking to the painting already on the way"],
    ]);
  });

  it("puts lines in the order they happened", () => {
    expect(
      told(
        { type: "tour", atMs: 9, event: "arrived", detail: "Water Lilies" },
        { type: "visitor", atMs: 4, text: "Hello" },
      ).map(([, text]) => text),
    ).toEqual(["Hello", "Arrived at Water Lilies"]);
  });

  it("words tour events for a reader", () => {
    expect(eventText("held", "the visitor is talking")).toBe("Stopped to listen");
    expect(eventText("changed", "out of time for The Bedroom")).toBe(
      "Tour changed: out of time for The Bedroom",
    );
    expect(eventText("finished", null)).toBe("Tour finished");
  });
});
