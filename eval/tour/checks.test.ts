import type { TourState, TraceStep } from "@museum/api-contract";
import { highlights } from "@museum/collection";
import { describe, expect, it } from "vitest";
import {
  ANSWERING_LIMIT_MS,
  arrivalBeforePresentation,
  groundedReplies,
  judge,
  neverStuck,
  type Observation,
  presentsCurrentStop,
  TourScenario,
  type VisitorTurn,
} from "./checks.ts";

const work = highlights()[0];
if (!work) throw new Error("no highlights");

const tour = (phase: TourState["phase"], current = 0): TourState => ({
  conversationId: "00000000-0000-4000-8000-000000000001",
  robotId: "guide-2",
  phase,
  plan: {
    stops: [
      {
        artworkId: work.id,
        title: work.title,
        artist: work.artist,
        exhibitId: "grande-jatte",
        minutes: 4,
      },
    ],
    minutes: 4,
    current,
  },
  audience: "general",
  phaseEndsMs: null,
  problem: null,
  updatedMs: 0,
});

const event = (atMs: number, name: string, detail: string | null = null): TraceStep => ({
  type: "tour",
  atMs,
  event: name,
  detail,
});
const presentation = (atMs: number): TraceStep => ({
  type: "robot",
  atMs,
  kind: "presentation",
  text: "…",
  artworkId: work.id,
});

function turn(reply: string, results: unknown[] = [], text = "question"): VisitorTurn {
  return {
    atMs: 0,
    doneMs: 1,
    item: 0,
    text,
    reply,
    steps: results.map((result) => ({
      type: "tool",
      atMs: 0,
      name: "get_artwork",
      arguments: {},
      ok: true,
      result,
      ms: 1,
    })),
    profile: { audience: "general", liked: [], notes: [], brief: false },
  };
}

describe("tour rules", () => {
  it("catches a presentation made while the robot is still walking", () => {
    expect(
      arrivalBeforePresentation([event(0, "moving"), event(1, "arrived"), presentation(2)]).passed,
    ).toBe(true);
    expect(arrivalBeforePresentation([event(0, "moving"), presentation(1)]).passed).toBe(false);
  });

  it("catches talking about a different work than the current stop", () => {
    const line = {
      conversationId: "c",
      robotId: "guide-2",
      kind: "presentation" as const,
      text: "",
      artworkId: 5,
      atMs: 0,
    };
    expect(presentsCurrentStop([{ atMs: 0, line, currentArtworkId: 5 }]).passed).toBe(true);
    expect(presentsCurrentStop([{ atMs: 0, line, currentArtworkId: 6 }]).passed).toBe(false);
  });

  it("catches a tour left answering for too long", () => {
    const states = [
      { atMs: 0, tour: tour("answering") },
      { atMs: ANSWERING_LIMIT_MS + 1, tour: tour("listening") },
    ];
    expect(neverStuck(states, ANSWERING_LIMIT_MS + 1).passed).toBe(false);
    expect(
      neverStuck(
        [
          { atMs: 0, tour: tour("answering") },
          { atMs: 1000, tour: tour("listening") },
        ],
        1000,
      ).passed,
    ).toBe(true);
  });

  it("accepts years from tools or the tour's works and rejects invented ones", () => {
    expect(groundedReplies([turn("It was painted in 1555.")], [work.id]).passed).toBe(false);
    expect(
      groundedReplies([turn("It was painted in 1555.", [{ date: "1555" }])], [work.id]).passed,
    ).toBe(true);
    const year = work.date?.match(/\d{4}/)?.[0];
    if (year) expect(groundedReplies([turn(`From ${year}.`)], [work.id]).passed).toBe(true);
  });

  it("rejects quoted titles that are not in the collection", () => {
    expect(groundedReplies([turn('You will love "The Starry Night Over Mars".')], []).passed).toBe(
      false,
    );
    expect(groundedReplies([turn(`Next is “${work.title}”.`)], []).passed).toBe(true);
  });
});

describe("judge", () => {
  const scenario = TourScenario.parse({
    id: "x",
    title: "x",
    start: { chat: "I'd like a 10-minute tour, I'm interested in Monet" },
    script: [
      {
        on: { phase: "listening", stop: 1 },
        say: "next please",
        expect: { tools: ["next_stop"], movesOn: true },
      },
    ],
    expect: { end: "finished", minPresentations: 1 },
  });

  const base = (): Observation => ({
    scenario,
    fired: [{ item: 0, atMs: 10, stateBefore: tour("listening") }],
    states: [
      { atMs: 0, tour: tour("walking") },
      { atMs: 10, tour: tour("listening") },
      { atMs: 20, tour: tour("finished") },
    ],
    speech: [
      {
        atMs: 5,
        line: {
          conversationId: "c",
          robotId: "guide-2",
          kind: "presentation",
          text: "",
          artworkId: work.id,
          atMs: 5,
        },
        currentArtworkId: work.id,
      },
    ],
    turns: [
      {
        ...turn("Off we go."),
        atMs: 10,
        steps: [
          {
            type: "tool",
            atMs: 10,
            name: "next_stop",
            arguments: {},
            ok: true,
            result: {},
            ms: 1,
          },
        ],
      },
    ],
    commands: [],
    trace: [
      event(0, "moving"),
      event(4, "arrived"),
      presentation(5),
      event(11, "moving"),
      event(12, "finished"),
    ],
    timedOut: false,
    error: null,
  });

  it("counts a goodbye at the last stop as finishing, but not one given on the way", () => {
    const atEnd = base();
    atEnd.trace.splice(-1, 1, event(12, "arrived"), event(13, "ended"));
    expect(judge(atEnd).passed).toBe(true);
    const onTheWay = base();
    onTheWay.trace.splice(-1, 1, event(13, "ended"));
    expect(judge(onTheWay).passed).toBe(false);
  });

  it("passes a tour that did what the script expected", () => {
    const result = judge(base());
    expect(result.checks.filter((c) => !c.passed)).toEqual([]);
    expect(result.passed).toBe(true);
  });

  it("fails when the visitor's request was not acted on", () => {
    const observation = base();
    observation.turns = [{ ...turn("Sure."), atMs: 10 }];
    observation.trace = observation.trace.filter((s) => !(s.type === "tour" && s.atMs === 11));
    const failed = judge(observation)
      .checks.filter((c) => !c.passed)
      .map((c) => c.name);
    expect(failed).toEqual(["“question” calls next_stop", "“question” moves on at once"]);
  });

  it("fails a step whose moment never came", () => {
    const observation = base();
    observation.fired = [];
    observation.turns = [];
    expect(judge(observation).checks.some((c) => c.name.includes("happens") && !c.passed)).toBe(
      true,
    );
  });
});
