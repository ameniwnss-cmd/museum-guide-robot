import { readFileSync } from "node:fs";
import { beforeAll, describe, expect, it } from "vitest";
import { FEATURE_NAMES } from "./features.ts";
import { RiskModel } from "./model.ts";

const LOAD_TIMEOUT_MS = 30_000;

const parity: { features: number[]; probability: number }[] = JSON.parse(
  readFileSync(new URL("../model/parity.json", import.meta.url), "utf8"),
);

describe("RiskModel", () => {
  let model: RiskModel;

  beforeAll(async () => {
    model = await RiskModel.load();
  }, LOAD_TIMEOUT_MS);

  it("was trained on the features this package computes", () => {
    expect(model.metadata.features).toEqual([...FEATURE_NAMES]);
    expect(model.metadata.horizonMinutes).toBe(120);
  });

  it("scores exactly like the Python model it was exported from", async () => {
    const scores = await model.score(parity.map((row) => row.features));
    scores.forEach((score, i) => {
      expect(score).toBeCloseTo(parity[i]?.probability ?? -1, 5);
    });
    expect(parity.some((row) => row.probability > model.threshold)).toBe(true);
  });

  it("rejects rows of the wrong width", async () => {
    await expect(model.score([[1, 2, 3]])).rejects.toThrow(/features/);
  });
});
