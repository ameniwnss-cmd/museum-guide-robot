import { describe, expect, it } from "vitest";
import { RRF_K, reciprocalRankFusion, vectorLiteral } from "./fusion.ts";

describe("reciprocalRankFusion", () => {
  it("ranks an item found by both lists above items found by one", () => {
    const fused = reciprocalRankFusion([
      ["a", "b"],
      ["c", "b"],
    ]);
    expect(fused[0]?.id).toBe("b");
  });

  it("scores by 1 / (k + rank)", () => {
    const [top] = reciprocalRankFusion([["a"], ["a"]]);
    expect(top?.score).toBeCloseTo(2 / (RRF_K + 1));
  });

  it("handles an empty ranking", () => {
    expect(reciprocalRankFusion([[], ["x"]]).map((r) => r.id)).toEqual(["x"]);
  });
});

describe("vectorLiteral", () => {
  it("formats a pgvector literal", () => {
    expect(vectorLiteral([0.5, -0.25])).toBe("[0.500000,-0.250000]");
  });
});
