import { describe, expect, it } from "vitest";
import {
  FEATURE_NAMES,
  features,
  HORIZON_MINUTES,
  inBand,
  minutesToExcursion,
  type Sample,
  slope,
  standardDeviation,
  trendAlarm,
  WINDOW_MINUTES,
} from "./features.ts";

const calm: Sample = { temperatureC: 21, humidityPct: 50, lux: 150, visitors: 10 };
const flat = (sample: Sample = calm) => Array.from({ length: WINDOW_MINUTES + 1 }, () => sample);
const ramp = (perMinute: Partial<Sample>) =>
  Array.from({ length: WINDOW_MINUTES + 1 }, (_, i) => ({
    temperatureC: calm.temperatureC + (perMinute.temperatureC ?? 0) * i,
    humidityPct: calm.humidityPct + (perMinute.humidityPct ?? 0) * i,
    lux: calm.lux + (perMinute.lux ?? 0) * i,
    visitors: calm.visitors + (perMinute.visitors ?? 0) * i,
  }));

const named = (values: number[]) =>
  Object.fromEntries(FEATURE_NAMES.map((name, i) => [name, values[i]]));

describe("features", () => {
  it("returns one value per feature name", () => {
    expect(features(flat())).toHaveLength(FEATURE_NAMES.length);
  });

  it("describes a steady room as steady", () => {
    const f = named(features(flat()));
    expect(f.temperature_slope).toBe(0);
    expect(f.temperature_std).toBe(0);
    expect(f.temperature_headroom_high).toBe(3);
    expect(f.humidity_headroom_low).toBe(10);
    expect(f.tightest_headroom).toBeCloseTo(0.5);
    expect(f.projected_headroom).toBeCloseTo(0.5);
    expect(f.minutes_to_crossing).toBe(240);
  });

  it("captures change, slope and projection of a warming room", () => {
    const f = named(features(ramp({ temperatureC: 0.05 })));
    expect(f.temperature_d5).toBeCloseTo(0.25);
    expect(f.temperature_d30).toBeCloseTo(1.5);
    expect(f.temperature_slope).toBeCloseTo(0.05);
    expect(f.temperature_projected).toBeCloseTo(21 + 1.5 + 0.05 * 60);
    expect(f.minutes_to_crossing).toBeCloseTo((24 - 22.5) / 0.05);
    expect(f.projected_headroom).toBeCloseTo((24 - 22.5 - 0.05 * 120) / 6);
  });

  it("rejects a window of the wrong length", () => {
    expect(() => features(flat().slice(1))).toThrow();
  });
});

describe("helpers", () => {
  it("fits a least-squares slope", () => {
    expect(slope([1, 3, 5, 7])).toBeCloseTo(2);
    expect(slope([4])).toBe(0);
  });

  it("computes a population standard deviation", () => {
    expect(standardDeviation([2, 4, 4, 4, 5, 5, 7, 9])).toBeCloseTo(2);
  });

  it("checks every reading against the conservation band", () => {
    expect(inBand(calm)).toBe(true);
    expect(inBand({ ...calm, temperatureC: 24.5 })).toBe(false);
    expect(inBand({ ...calm, humidityPct: 38 })).toBe(false);
    expect(inBand({ ...calm, lux: 320 })).toBe(false);
  });
});

describe("trendAlarm", () => {
  it("fires when the current trend leaves the band within the horizon", () => {
    expect(trendAlarm(ramp({ temperatureC: 0.03 }))).toBe(true);
    expect(trendAlarm(ramp({ temperatureC: 0.005 }))).toBe(false);
    expect(trendAlarm(flat())).toBe(false);
  });
});

describe("minutesToExcursion", () => {
  it("counts minutes to the next reading outside the band", () => {
    const hot = { ...calm, temperatureC: 25 };
    const result = minutesToExcursion([calm, calm, calm, hot, calm]);
    expect(result.slice(0, 4)).toEqual([3, 2, 1, Number.POSITIVE_INFINITY]);
    expect(result[4]).toBe(Number.POSITIVE_INFINITY);
  });

  it("uses a two-hour horizon", () => {
    expect(HORIZON_MINUTES).toBe(120);
  });
});
