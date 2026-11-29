import { FEATURE_NAMES, type RiskScorer, WINDOW_MINUTES } from "@museum/conservation";
import { encode } from "@museum/protocol";
import { museum } from "@museum/venue";
import { describe, expect, it } from "vitest";
import { Operations } from "../operations.ts";
import { MemoryStore } from "../testing/memoryStore.ts";
import { CLEAR_RATIO, MAX_MISSING_MINUTES, MINUTE_MS, RiskMonitor } from "./monitor.ts";

const THRESHOLD = 0.2;

class FakeScorer implements RiskScorer {
  readonly threshold = THRESHOLD;
  readonly seen: number[][] = [];
  probability = 0.5;

  async score(rows: readonly (readonly number[])[]): Promise<number[]> {
    this.seen.push(...rows.map((row) => [...row]));
    return rows.map(() => this.probability);
  }
}

const calm = (minute: number, temperatureC = 21) => ({
  ts: minute * MINUTE_MS + 1_000,
  temperatureC,
  humidityPct: 50,
  lux: 150,
});

async function feed(monitor: RiskMonitor, minutes: number[], temperatureC = 21) {
  let last = null;
  for (const minute of minutes) {
    last = await monitor.observeArtwork("art-1", "gallery", calm(minute, temperatureC));
  }
  return last;
}

const range = (from: number, to: number) =>
  Array.from({ length: to - from + 1 }, (_, i) => from + i);

describe("RiskMonitor", () => {
  it("scores a minute once it is complete and the window is full", async () => {
    const scorer = new FakeScorer();
    const monitor = new RiskMonitor(scorer);
    expect(await feed(monitor, range(0, WINDOW_MINUTES))).toBeNull();
    const risk = await feed(monitor, [WINDOW_MINUTES + 1]);
    expect(risk).toMatchObject({ deviceId: "art-1", probability: 0.5, minute: WINDOW_MINUTES });
    expect(scorer.seen[0]).toHaveLength(FEATURE_NAMES.length);
  });

  it("averages several readings within one minute", async () => {
    const scorer = new FakeScorer();
    const monitor = new RiskMonitor(scorer);
    await feed(monitor, range(0, WINDOW_MINUTES - 1));
    await monitor.observeArtwork("art-1", "gallery", calm(WINDOW_MINUTES, 20));
    await monitor.observeArtwork("art-1", "gallery", calm(WINDOW_MINUTES, 22));
    await feed(monitor, [WINDOW_MINUTES + 1]);
    expect(scorer.seen[0]?.[FEATURE_NAMES.indexOf("temperature")]).toBeCloseTo(21);
  });

  it("bridges short gaps but refuses long ones", async () => {
    const short = new RiskMonitor(new FakeScorer());
    const gap = range(0, WINDOW_MINUTES + 1).filter(
      (m) => m < 10 || m > 10 + MAX_MISSING_MINUTES - 1,
    );
    expect(await feed(short, gap)).not.toBeNull();

    const long = new RiskMonitor(new FakeScorer());
    const hole = range(0, WINDOW_MINUTES + 1).filter((m) => m < 10 || m > 10 + MAX_MISSING_MINUTES);
    expect(await feed(long, hole)).toBeNull();
  });

  it("alerts above the threshold and clears only well below it", async () => {
    const scorer = new FakeScorer();
    const monitor = new RiskMonitor(scorer);
    const risk = await feed(monitor, range(0, WINDOW_MINUTES + 1));
    if (!risk) throw new Error("no risk");
    const at = (probability: number) => ({ ...risk, probability });
    expect(monitor.shouldAlert(at(THRESHOLD), false)).toBe(true);
    expect(monitor.shouldAlert(at(THRESHOLD * 0.9), false)).toBe(false);
    expect(monitor.shouldAlert(at(THRESHOLD * 0.9), true)).toBe(true);
    expect(monitor.shouldAlert(at(THRESHOLD * CLEAR_RATIO * 0.9), true)).toBe(false);
  });

  it("leaves readings already out of range to the fixed alarm", async () => {
    const monitor = new RiskMonitor(new FakeScorer());
    const risk = await feed(monitor, range(0, WINDOW_MINUTES + 1), 26);
    expect(risk?.inBand).toBe(false);
    if (risk) expect(monitor.shouldAlert(risk, false)).toBe(false);
  });
});

describe("Operations with a risk monitor", () => {
  it("publishes the risk and raises a conservation alert", async () => {
    const scorer = new FakeScorer();
    const operations = new Operations({
      venue: museum,
      store: new MemoryStore(),
      publish: async () => {},
      broadcast: () => {},
      logger: { info: () => {}, warn: () => {} },
      risk: new RiskMonitor(scorer),
    });
    await operations.start();
    for (const minute of range(0, WINDOW_MINUTES + 1)) {
      const reading = { seq: minute, ...calm(minute), vibrationG: 0 };
      const { topic, payload } = encode("artwork", "art-1", "telemetry", reading);
      await operations.handleMessage(topic, payload, false, reading.ts);
    }
    const view = operations.registry.view("art-1");
    expect(view?.kind === "artwork" && view.risk).toBe(0.5);
    expect(operations.alerts.openAlerts()).toContainEqual(
      expect.objectContaining({ kind: "conservation-risk", roomId: "gallery" }),
    );
  });
});

describe("risk alert wording", () => {
  it("states the chance plainly and keeps low risks informational", async () => {
    const scorer = new FakeScorer();
    scorer.probability = 0.25;
    const operations = new Operations({
      venue: museum,
      store: new MemoryStore(),
      publish: async () => {},
      broadcast: () => {},
      logger: { info: () => {}, warn: () => {} },
      risk: new RiskMonitor(scorer),
    });
    await operations.start();
    for (const minute of range(0, WINDOW_MINUTES + 1)) {
      const reading = { seq: minute, ...calm(minute), vibrationG: 0 };
      const { topic, payload } = encode("artwork", "art-1", "telemetry", reading);
      await operations.handleMessage(topic, payload, false, reading.ts);
    }
    expect(operations.alerts.openAlerts()).toContainEqual(
      expect.objectContaining({
        kind: "conservation-risk",
        severity: "info",
        message:
          "Impressionist Highlights: 25% chance the climate leaves the safe range within 2 hours",
      }),
    );
  });
});
