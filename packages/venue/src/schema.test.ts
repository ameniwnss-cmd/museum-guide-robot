import { describe, expect, it } from "vitest";
import { museum } from "./index.ts";
import { contains, doorExit, REST_OF_MUSEUM, type Rect, Venue } from "./schema.ts";

const clone = () => structuredClone(museum) as Venue;

const issuesOf = (venue: unknown) => {
  const result = Venue.safeParse(venue);
  return result.success ? [] : result.error.issues.map((issue) => issue.message);
};

const center = (rect: Rect) => ({ x: rect.x + rect.w / 2, y: rect.y + rect.h / 2 });

describe("museum layout", () => {
  it("is valid", () => {
    expect(issuesOf(museum)).toEqual([]);
  });

  it("runs one board of each kind live in Wokwi", () => {
    const live = museum.devices.filter((d) => d.runtime === "wokwi").map((d) => d.kind);
    expect(live.sort()).toEqual(["artwork", "robot", "room"]);
  });

  it("maps every public room to a real AIC gallery", () => {
    for (const room of museum.rooms.filter((r) => r.public)) {
      expect(room.aic?.title).toBe(room.name);
    }
  });

  it("places galleries on the map in the same order as their real coordinates", () => {
    const galleries = museum.rooms.flatMap((r) =>
      r.aic ? [{ aic: r.aic, at: center(r.bounds) }] : [],
    );
    for (const a of galleries) {
      for (const b of galleries) {
        if (b.aic.longitude - a.aic.longitude > 5e-5) expect(b.at.x).toBeGreaterThan(a.at.x);
        if (b.aic.latitude - a.aic.latitude > 3e-5) expect(b.at.y).toBeLessThan(a.at.y);
      }
    }
  });

  it("lets a robot reach every room from the dock", () => {
    const reached = new Set([museum.dock.roomId]);
    let grew = true;
    while (grew) {
      grew = false;
      for (const door of museum.doors) {
        if (door.to === REST_OF_MUSEUM) continue;
        for (const [a, b] of [
          [door.from, door.to],
          [door.to, door.from],
        ] as const) {
          if (reached.has(a) && !reached.has(b)) {
            reached.add(b);
            grew = true;
          }
        }
      }
    }
    expect([...reached].sort()).toEqual(museum.rooms.map((r) => r.id).sort());
  });
});

describe("venue validation", () => {
  it("rejects overlapping rooms", () => {
    const venue = clone();
    const room = venue.rooms.find((r) => r.id === "gallery-240");
    if (room) room.bounds.x = 20;
    expect(issuesOf(venue)).toContain('rooms "gallery-201" and "gallery-240" overlap');
  });

  it("rejects a door that does not open into its target room", () => {
    const venue = clone();
    const door = venue.doors.find((d) => d.id === "door-201-240");
    if (door) door.side = "s";
    expect(issuesOf(venue)).toContain('door "door-201-240" does not open into "gallery-240"');
  });

  it("rejects a passage that does not leave the mapped area", () => {
    const venue = clone();
    const door = venue.doors.find((d) => d.id === "west-passage");
    if (door) door.side = "e";
    expect(issuesOf(venue)).toContain('door "west-passage" does not lead out of the mapped area');
  });

  it("rejects a device in an unknown room", () => {
    const venue = clone();
    const device = venue.devices.find((d) => d.id === "art-243");
    if (device?.kind === "artwork") device.roomId = "basement";
    expect(issuesOf(venue)).toContain('device "art-243" is in unknown room "basement"');
  });

  it("rejects a public room without a room node", () => {
    const venue = clone();
    venue.devices = venue.devices.filter((d) => d.id !== "rn-243");
    expect(issuesOf(venue)).toContain('room "gallery-243" needs exactly one room node, found 0');
  });

  it("does not require a room node in a staff-only room", () => {
    expect(museum.devices.some((d) => d.kind === "room" && d.roomId === "robot-bay")).toBe(false);
  });

  it("rejects two rooms mapped to the same AIC gallery", () => {
    const venue = clone();
    const [first, second] = venue.rooms;
    if (first && second) second.aic = first.aic;
    expect(issuesOf(venue).some((m) => m.startsWith("two rooms map to AIC gallery"))).toBe(true);
  });

  it("rejects duplicate device ids", () => {
    const venue = clone();
    venue.devices.push({ kind: "robot", id: "guide-1", runtime: "twin" });
    expect(issuesOf(venue)).toContain('duplicate device "guide-1"');
  });
});

describe("geometry helpers", () => {
  it("treats the right and bottom edges as outside the rectangle", () => {
    const rect = { x: 0, y: 0, w: 2, h: 2 };
    expect(contains(rect, { x: 1, y: 1 })).toBe(true);
    expect(contains(rect, { x: 2, y: 1 })).toBe(false);
  });

  it("steps a door tile toward its side", () => {
    const door = museum.doors.find((d) => d.id === "west-passage");
    expect(door && doorExit(door)).toEqual({ x: -1, y: 7 });
  });
});
