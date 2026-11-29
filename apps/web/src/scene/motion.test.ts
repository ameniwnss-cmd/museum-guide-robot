import { describe, expect, it } from "vitest";
import { RENDER_DELAY_MS, Track, turnToward } from "./motion.ts";

describe("Track", () => {
  it("interpolates between the positions the simulator reported", () => {
    const track = new Track();
    track.push({ x: 0, y: 0 }, 1000);
    track.push({ x: 1, y: 2 }, 1200);
    expect(track.at(1100 + RENDER_DELAY_MS)).toEqual({ x: 0.5, y: 1 });
  });

  it("holds the ends instead of guessing ahead", () => {
    const track = new Track();
    expect(track.at(0)).toBeNull();
    track.push({ x: 1, y: 1 }, 1000);
    track.push({ x: 2, y: 1 }, 1250);
    expect(track.at(0)).toEqual({ x: 1, y: 1 });
    expect(track.at(9000)).toEqual({ x: 2, y: 1 });
  });

  it("jumps straight to a position that is too far to have been walked", () => {
    const track = new Track();
    track.push({ x: 1, y: 1 }, 1000);
    track.push({ x: 12, y: 20 }, 1250);
    expect(track.at(1100)).toEqual({ x: 12, y: 20 });
  });
});

describe("turnToward", () => {
  it("turns the short way round", () => {
    const turned = turnToward(Math.PI - 0.1, -Math.PI + 0.1, 0.5);
    expect(turned).toBeCloseTo(Math.PI);
  });
});
