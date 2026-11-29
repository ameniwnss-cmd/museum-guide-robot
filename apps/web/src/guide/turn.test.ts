import type { TraceStep, TurnResult } from "@museum/api-contract";
import { describe, expect, it } from "vitest";
import { actionsOf, sourcesOf } from "./turn.ts";

const BEDROOM = 28560;
const GRANDE_JATTE = 27992;
const SELF_PORTRAIT = 80607;

function turn(reply: string, steps: TraceStep[]): TurnResult {
  return {
    conversationId: "00000000-0000-4000-8000-000000000000",
    reply,
    steps,
    tour: null,
    profile: { audience: "general", liked: [], notes: [], brief: false },
  };
}

const tool = (name: string, args: unknown, result: unknown, ok = true): TraceStep => ({
  type: "tool",
  atMs: 0,
  name,
  arguments: args,
  ok,
  result,
  ms: 1,
});

const search = (...ids: number[]) =>
  tool("search_collection", { query: "q" }, { results: ids.map((artwork_id) => ({ artwork_id })) });

describe("sourcesOf", () => {
  it("cites only the consulted works the reply actually names", () => {
    const sources = sourcesOf(
      turn("Van Gogh's “The Bedroom” is in Gallery 241.", [search(BEDROOM, SELF_PORTRAIT)]),
    );
    expect(sources.map((a) => a.id)).toEqual([BEDROOM]);
  });

  it("matches a title shortened before its date suffix", () => {
    const sources = sourcesOf(turn("A Sunday on La Grande Jatte is huge.", [search(GRANDE_JATTE)]));
    expect(sources.map((a) => a.id)).toEqual([GRANDE_JATTE]);
  });

  it("includes works fetched with get_artwork and ignores failed tools", () => {
    const sources = sourcesOf(
      turn("The Bedroom and the Self-Portrait.", [
        tool("get_artwork", { artwork_id: BEDROOM }, {}),
        tool("get_artwork", { artwork_id: SELF_PORTRAIT }, "missing", false),
      ]),
    );
    expect(sources.map((a) => a.id)).toEqual([BEDROOM]);
  });
});

describe("actionsOf", () => {
  it("describes what the robot physically did", () => {
    const actions = actionsOf(
      turn("Follow me!", [
        tool("start_tour", { minutes: 2 }, {}),
        tool("go_to", { exhibit_id: "the-bedroom" }, {}),
        tool("call_staff", { reason: "lost child", urgent: true }, {}),
        tool("go_to", { exhibit_id: "water-lilies" }, "offline", false),
      ]),
    );
    expect(actions).toEqual(["Tour started", "Walking to The Bedroom", "Staff alerted"]);
  });
});
