import type { TraceStep } from "@museum/api-contract";
import { describe, expect, it } from "vitest";
import { splitTurns, turnTotals } from "./turns.ts";

const steps: TraceStep[] = [
  { type: "visitor", atMs: 0, text: "hi" },
  {
    type: "model",
    atMs: 1,
    model: "m",
    ms: 300,
    promptTokens: 1000,
    completionTokens: 20,
    reasoning: null,
    toolCalls: [{ name: "search_collection", arguments: "{}" }],
  },
  { type: "tool", atMs: 2, name: "search_collection", arguments: {}, ok: true, result: {}, ms: 50 },
  {
    type: "model",
    atMs: 3,
    model: "m",
    ms: 200,
    promptTokens: 1100,
    completionTokens: 30,
    reasoning: "answer",
    toolCalls: [],
  },
  { type: "reply", atMs: 4, text: "hello" },
  { type: "visitor", atMs: 5, text: "bye" },
  { type: "reply", atMs: 6, text: "goodbye" },
];

describe("splitTurns", () => {
  it("starts a new turn at each visitor message and numbers steps in order", () => {
    const turns = splitTurns(steps);
    expect(turns.map((t) => t.number)).toEqual([1, 2]);
    expect(turns[0]?.steps.map((s) => s.seq)).toEqual([0, 1, 2, 3, 4]);
    expect(turns[1]?.steps.map((s) => s.seq)).toEqual([5, 6]);
  });
});

describe("turnTotals", () => {
  it("adds up model time, tool time and tokens", () => {
    const [first] = splitTurns(steps);
    if (!first) throw new Error("no turn");
    expect(turnTotals(first)).toEqual({ modelMs: 500, toolMs: 50, tokens: 2150, calls: 2 });
  });
});

describe("splitTurns with a guided tour", () => {
  it("groups robot-initiated steps after an answer into a tour segment", () => {
    const tour: TraceStep[] = [
      { type: "visitor", atMs: 0, text: "tour please" },
      { type: "reply", atMs: 1, text: "Follow me" },
      { type: "tour", atMs: 2, event: "arrived", detail: "Gallery 240" },
      {
        type: "robot",
        atMs: 3,
        kind: "presentation",
        text: "This is…",
        artworkId: 1,
      },
      { type: "visitor", atMs: 4, text: "who painted it?" },
      { type: "reply", atMs: 5, text: "Monet" },
    ];
    const turns = splitTurns(tour);
    expect(turns.map((t) => [t.kind, t.number])).toEqual([
      ["question", 1],
      ["tour", 0],
      ["question", 2],
    ]);
    expect(turns[1]?.steps.map((s) => s.seq)).toEqual([2, 3]);
  });

  it("starts with a tour segment when the tour was started from the tablet", () => {
    const turns = splitTurns([
      { type: "tour", atMs: 0, event: "started", detail: null },
      { type: "robot", atMs: 1, kind: "welcome", text: "Welcome!", artworkId: null },
    ]);
    expect(turns.map((t) => t.kind)).toEqual(["tour"]);
  });
});
