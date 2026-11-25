import { describe, expect, it } from "vitest";
import { centerOf, distance, Floor } from "./geometry.ts";
import { museum } from "./index.ts";

const floor = new Floor(museum);

describe("movement", () => {
  it("moves freely inside a room", () => {
    expect(floor.passable({ x: 2, y: 2 }, { x: 3, y: 2 })).toBe(true);
  });

  it("only crosses between rooms through a doorway", () => {
    expect(floor.passable({ x: 22, y: 7 }, { x: 23, y: 7 })).toBe(true);
    expect(floor.passable({ x: 22, y: 3 }, { x: 23, y: 3 })).toBe(false);
    expect(floor.passable({ x: 0, y: 7 }, { x: -1, y: 7 })).toBe(false);
  });

  it("finds a route from the robot bay to Gallery 243 through the doorways", () => {
    const path = floor.findPath(centerOf(museum.dock.at), floor.center("gallery-243"));
    expect(path).not.toBeNull();
    const rooms = new Set(path?.map((p) => floor.roomAt(p)?.id));
    expect(rooms).toContain("gallery-240");
    expect(rooms.has("gallery-241") || rooms.has("gallery-242")).toBe(true);
    for (let i = 1; i < (path?.length ?? 0) - 1; i++) {
      const a = path?.[i - 1];
      const b = path?.[i];
      if (a && b) expect(distance(a, b)).toBeCloseTo(1);
    }
    expect(path?.at(-1)).toEqual(floor.center("gallery-243"));
  });

  it("returns no route to a point outside the building", () => {
    expect(floor.findPath(floor.center("gallery-201"), { x: 70, y: 3 })).toBeNull();
  });
});

describe("paintings on walls", () => {
  it("hangs every painting on a distinct wall tile away from doorways", () => {
    const slots = floor.wallSlots("gallery-201", 26);
    expect(new Set(slots.map((s) => `${s.tile.x},${s.tile.y}`)).size).toBe(26);
    for (const slot of slots) {
      expect(floor.roomAt(slot.viewing)?.id).toBe("gallery-201");
      expect(floor.roomAt(centerOf(slot.tile))?.id).toBe("gallery-201");
    }
  });

  it("fits the smallest gallery and refuses more paintings than walls", () => {
    expect(floor.wallSlots("gallery-242", 7)).toHaveLength(7);
    expect(() => floor.wallSlots("gallery-242", 200)).toThrow(/wall slots/);
  });
});

describe("beacons", () => {
  it("hears the room it is in loudest", () => {
    const rssi = floor.beaconRssi(floor.center("gallery-241"));
    const loudest = Object.entries(rssi).sort((a, b) => b[1] - a[1])[0];
    expect(loudest?.[0]).toBe("gallery-241");
    expect(loudest?.[1]).toBeGreaterThanOrEqual(-60);
  });

  it("gets weaker with distance and through walls", () => {
    const near = floor.beaconRssi({ x: 30, y: 7 })["gallery-240"] ?? -200;
    const far = floor.beaconRssi({ x: 25, y: 1 })["gallery-240"] ?? -200;
    const otherRoom = floor.beaconRssi({ x: 21, y: 7 })["gallery-240"] ?? -200;
    expect(near).toBeGreaterThan(far);
    expect(far).toBeGreaterThan(otherRoom);
  });
});
