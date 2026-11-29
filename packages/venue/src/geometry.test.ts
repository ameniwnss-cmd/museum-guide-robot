import { describe, expect, it } from "vitest";
import { centerOf, distance, Floor, nearestAhead, tileOf } from "./geometry.ts";
import { museum } from "./index.ts";

const floor = new Floor(museum);

describe("movement", () => {
  it("moves freely across open floor", () => {
    expect(floor.passable({ x: 2, y: 2 }, { x: 3, y: 2 })).toBe(true);
  });

  it("walks around the benches", () => {
    expect(floor.passable({ x: 7, y: 7 }, { x: 7, y: 8 })).toBe(false);
    const path = floor.findPath(floor.place("grande-jatte"), floor.place("paris-street"));
    expect(path).not.toBeNull();
    for (const point of path ?? []) expect(floor.blocked(tileOf(point))).toBe(false);
  });

  it("takes unit steps and ends exactly at the viewing spot", () => {
    const path = floor.findPath(floor.place("robot-bay"), floor.place("the-bedroom")) ?? [];
    for (let i = 1; i < path.length - 1; i++) {
      const a = path[i - 1];
      const b = path[i];
      if (a && b) expect(distance(a, b)).toBeCloseTo(1);
    }
    expect(path.at(-1)).toEqual(floor.place("the-bedroom"));
  });

  it("returns no route to a point outside the room", () => {
    expect(floor.findPath(floor.place("robot-bay"), { x: 30, y: 3 })).toBeNull();
  });
});

describe("places", () => {
  it("knows every painting, the dock and the room", () => {
    expect(floor.isPlace("the-bedroom")).toBe(true);
    expect(floor.isPlace("robot-bay")).toBe(true);
    expect(floor.isPlace("gallery")).toBe(true);
    expect(floor.isPlace("gallery-241")).toBe(false);
  });

  it("finds a painting by its artwork id", () => {
    expect(floor.exhibitFor(28560)?.id).toBe("the-bedroom");
  });

  it("names the spot the robot stands at, or the room when it is between spots", () => {
    expect(floor.placeAt(floor.place("water-lilies"))).toBe("water-lilies");
    expect(floor.placeAt(centerOf(museum.dock.at))).toBe("robot-bay");
    expect(floor.placeAt({ x: 8, y: 11.5 })).toBe("gallery");
  });

  it("lists each painting's wall slot with its viewing spot", () => {
    const slots = floor.exhibitSlots("gallery");
    expect(slots).toHaveLength(8);
    for (const slot of slots) expect(floor.roomAt(slot.viewing)?.id).toBe("gallery");
  });
});

describe("beacons", () => {
  it("hears the painting it stands at loudest", () => {
    const rssi = floor.beaconRssi(floor.place("moulin-rouge"));
    const loudest = Object.entries(rssi).sort((a, b) => b[1] - a[1])[0];
    expect(loudest?.[0]).toBe("moulin-rouge");
    expect(loudest?.[1]).toBeGreaterThanOrEqual(-60);
  });

  it("has a beacon at the dock and gets weaker with distance", () => {
    const near = floor.beaconRssi(floor.place("robot-bay"))["robot-bay"] ?? -200;
    const far = floor.beaconRssi(floor.place("two-sisters"))["robot-bay"] ?? -200;
    expect(near).toBeGreaterThan(far);
  });
});

describe("nearestAhead", () => {
  const here = { x: 0, y: 0 };
  const east = { x: 1, y: 0 };

  it("sees only what is in the corridor in front", () => {
    expect(nearestAhead(here, east, [{ x: 1.5, y: 0.2 }], 2)).toBeCloseTo(1.5);
    expect(nearestAhead(here, east, [{ x: -1, y: 0 }], 2)).toBeNull();
    expect(nearestAhead(here, east, [{ x: 1, y: 1 }], 2)).toBeNull();
    expect(nearestAhead(here, east, [{ x: 3, y: 0 }], 2)).toBeNull();
  });

  it("reports the closest of several", () => {
    expect(
      nearestAhead(
        here,
        east,
        [
          { x: 1.8, y: 0 },
          { x: 0.7, y: -0.1 },
        ],
        2,
      ),
    ).toBeCloseTo(0.7);
  });
});

describe("stations", () => {
  const floor = new Floor(museum);

  it("treats the usher's post as a place robots can drive to and recognise", () => {
    expect(floor.isPlace("door-post")).toBe(true);
    const post = floor.place("door-post");
    expect(floor.placeAt(post)).toBe("door-post");
    expect(floor.beaconRssi(post)["door-post"]).toBeGreaterThan(-40);
  });
});
