import { describe, expect, it } from "vitest";
import { firstHitRank, percentile, summarizeRanks } from "./metrics.ts";

describe("firstHitRank", () => {
  it("counts each artwork once even when several passages match it", () => {
    expect(firstHitRank([7, 7, 7, 3], [3])).toBe(2);
  });

  it("accepts any of several expected artworks", () => {
    expect(firstHitRank([1, 2, 3], [9, 3, 2])).toBe(2);
  });

  it("returns null when nothing matches", () => {
    expect(firstHitRank([1, 2], [5])).toBeNull();
  });
});

describe("summarizeRanks", () => {
  it("computes hit@1, recall@5 and MRR@10", () => {
    const summary = summarizeRanks([1, 2, 6, null]);
    expect(summary.hitAt1).toBe(0.25);
    expect(summary.recallAt5).toBe(0.5);
    expect(summary.mrrAt10).toBeCloseTo((1 + 0.5 + 1 / 6) / 4);
  });

  it("ignores hits beyond rank 10 for MRR", () => {
    expect(summarizeRanks([11]).mrrAt10).toBe(0);
  });

  it("handles an empty set", () => {
    expect(summarizeRanks([]).count).toBe(0);
  });
});

describe("percentile", () => {
  it("uses the nearest-rank method", () => {
    const values = [5, 1, 4, 2, 3];
    expect(percentile(values, 50)).toBe(3);
    expect(percentile(values, 95)).toBe(5);
  });

  it("returns zero for no values", () => {
    expect(percentile([], 50)).toBe(0);
  });
});
