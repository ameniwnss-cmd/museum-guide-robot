import { describe, expect, it } from "vitest";
import { extent, nearest, samples, segments } from "./series.ts";

const at = (ts: number, value: number | null) => ({ ts, values: { lux: value } });

describe("history series", () => {
  it("skips missing values and points before the window", () => {
    expect(samples([at(1, 5), at(10, null), at(20, 7)], "lux", 5)).toEqual([{ ts: 20, value: 7 }]);
  });

  it("breaks the line where readings stopped", () => {
    const list = [0, 10, 20, 100, 110].map((ts) => ({ ts, value: ts }));
    expect(segments(list, 30).map((s) => s.map((p) => p.ts))).toEqual([
      [0, 10, 20],
      [100, 110],
    ]);
  });

  it("keeps the limits visible and does not go below zero", () => {
    expect(extent([100, 120], [0, 300])).toEqual([0, 330]);
    expect(extent([], [18, 24])).toEqual([17.4, 24.6]);
  });

  it("finds the reading closest to a time", () => {
    const list = [
      { ts: 0, value: 1 },
      { ts: 10, value: 2 },
    ];
    expect(nearest(list, 7)?.value).toBe(2);
    expect(nearest([], 7)).toBeUndefined();
  });
});
