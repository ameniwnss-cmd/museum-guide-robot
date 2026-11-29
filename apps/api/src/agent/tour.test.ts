import { describe, expect, it } from "vitest";
import {
  estimateMinutes,
  MAX_STOP_MINUTES,
  MAX_WORDS,
  MIN_WORDS,
  MOVE_MINUTES,
  planTour,
  planWholeRoom,
  shortestWalk,
  stopMinutes,
  type TourCandidate,
  talkWords,
} from "./tour.ts";

let nextId = 1;
const work = (x: number): TourCandidate => ({
  artworkId: nextId++,
  title: `Work ${nextId}`,
  artist: null,
  exhibitId: `spot-${nextId}`,
  at: { x, y: 0 },
});

describe("planTour", () => {
  const start = { x: 0, y: 0 };

  it("fits three short stops into a two-minute tour", () => {
    const plan = planTour({ candidates: [work(1), work(2), work(3), work(4)], start, minutes: 2 });
    expect(plan.stops).toHaveLength(3);
    expect(plan.minutes).toBeLessThanOrEqual(2.05);
  });

  it("always keeps at least one work, even for a one-minute visit", () => {
    expect(planTour({ candidates: [work(1), work(2)], start, minutes: 1 }).stops).toHaveLength(1);
  });

  it("keeps the visitor's first choices and drops the last ones when time is short", () => {
    const first = work(9);
    const second = work(5);
    const third = work(1);
    const plan = planTour({ candidates: [first, second, third], start, minutes: 1.3 });
    expect(plan.stops.map((s) => s.artworkId).sort()).toEqual(
      [first.artworkId, second.artworkId].sort(),
    );
  });

  it("walks the chosen works in a short order", () => {
    const far = work(9);
    const middle = work(5);
    const near = work(1);
    const plan = planTour({ candidates: [far, near, middle], start, minutes: 30 });
    expect(plan.stops.map((s) => s.artworkId)).toEqual([
      near.artworkId,
      middle.artworkId,
      far.artworkId,
    ]);
  });

  it("gives each work more time on a long tour, up to a limit", () => {
    const plan = planTour({ candidates: [work(1), work(2)], start, minutes: 60 });
    expect(plan.stops.every((s) => s.minutes === MAX_STOP_MINUTES)).toBe(true);
  });

  it("shows the works they asked for first, even when others are nearer", () => {
    const loved = [work(20), work(14)];
    const plan = planTour({
      candidates: [...loved, work(1), work(2), work(3)],
      start,
      minutes: 5,
      wanted: 2,
    });
    expect(plan.stops.slice(0, 2).map((s) => s.artworkId)).toEqual([
      loved[0]?.artworkId,
      loved[1]?.artworkId,
    ]);
    expect(plan.stops.length).toBeLessThanOrEqual(4);
  });

  it("lists each work once", () => {
    const repeated = work(1);
    expect(planTour({ candidates: [repeated, repeated], start, minutes: 60 }).stops).toHaveLength(
      1,
    );
  });
});

describe("planWholeRoom", () => {
  const start = { x: 0, y: 0 };
  const works = [work(6), work(12), work(18), work(24), work(30), work(36), work(42), work(48)];

  it("walks past every work when the time allows a sentence at each", () => {
    const result = planWholeRoom({ candidates: works, start, minutes: 2 });
    expect(result).toMatchObject({ kind: "express", plan: { minutes: 2 } });
    expect(result.kind === "express" && result.plan.stops).toHaveLength(8);
  });

  it("says so when even a brisk walk does not fit", () => {
    const result = planWholeRoom({ candidates: works, start, minutes: 1 });
    expect(result.kind).toBe("overview");
    expect(result.kind === "overview" && result.minutesNeeded).toBeGreaterThan(1);
  });

  it("gives an ordinary tour of everything when there is plenty of time", () => {
    expect(planWholeRoom({ candidates: works, start, minutes: 25 }).kind).toBe("unhurried");
  });

  it("finds the shortest walk", () => {
    const { order, metres } = shortestWalk(start, [work(9), work(1), work(5)]);
    expect(order.map((w) => w.at.x)).toEqual([1, 5, 9]);
    expect(metres).toBe(9);
  });
});

describe("time budget", () => {
  it("estimates time as stops plus a short walk to each", () => {
    expect(estimateMinutes([{ minutes: 2 }, { minutes: 1 }])).toBe(3 + 2 * MOVE_MINUTES);
  });

  it("shares the minutes left between the stops", () => {
    expect(stopMinutes(5, 2)).toBeCloseTo(2.25);
  });

  it("turns the time at a work into a number of words to say", () => {
    expect(talkWords(0.1)).toBe(MIN_WORDS);
    expect(talkWords(0.4)).toBe(42);
    expect(talkWords(1)).toBe(105);
    expect(talkWords(10)).toBe(MAX_WORDS);
  });
});
