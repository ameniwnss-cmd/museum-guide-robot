import { describe, expect, it } from "vitest";
import { museum } from "./index.ts";
import { contains, doorExit, onWall, Venue } from "./schema.ts";

const clone = () => structuredClone(museum) as Venue;

const issuesOf = (venue: unknown) => {
  const result = Venue.safeParse(venue);
  return result.success ? [] : result.error.issues.map((issue) => issue.message);
};

describe("gallery layout", () => {
  it("is valid", () => {
    expect(issuesOf(museum)).toEqual([]);
  });

  it("hangs eight works by eight different artists", () => {
    expect(museum.exhibits).toHaveLength(8);
    expect(new Set(museum.exhibits.map((e) => e.artworkId)).size).toBe(8);
  });

  it("runs one board of each kind live in Wokwi", () => {
    const live = museum.devices.filter((d) => d.runtime === "wokwi").map((d) => d.kind);
    expect(live.sort()).toEqual(["artwork", "robot", "room"]);
  });

  it("keeps a software room counter so crowding is known without Wokwi", () => {
    expect(museum.devices.some((d) => d.kind === "room" && d.runtime === "twin")).toBe(true);
  });
});

describe("venue validation", () => {
  it("rejects an exhibit that is not on its wall", () => {
    const venue = clone();
    const exhibit = venue.exhibits[0];
    if (exhibit) exhibit.wall = "s";
    expect(issuesOf(venue)).toContain(`exhibit "${exhibit?.id}" is not on the s wall of "gallery"`);
  });

  it("rejects a viewing spot on a bench", () => {
    const venue = clone();
    const exhibit = venue.exhibits[0];
    if (exhibit) exhibit.viewing = { x: 7, y: 8 };
    expect(issuesOf(venue)).toContain(
      `exhibit "${exhibit?.id}" cannot be viewed from its viewing spot`,
    );
  });

  it("rejects the same work hung twice", () => {
    const venue = clone();
    const [first, second] = venue.exhibits;
    if (first && second) second.artworkId = first.artworkId;
    expect(issuesOf(venue)).toContain(`artwork ${first?.artworkId} is hung twice`);
  });

  it("rejects a place name used twice", () => {
    const venue = clone();
    const exhibit = venue.exhibits[0];
    if (exhibit) exhibit.id = "robot-bay";
    expect(issuesOf(venue)).toContain('duplicate place "robot-bay"');
  });

  it("rejects an entrance that does not leave the mapped area", () => {
    const venue = clone();
    const door = venue.doors[0];
    if (door) door.side = "n";
    expect(issuesOf(venue)).toContain('door "entrance" does not lead out of the mapped area');
  });

  it("rejects a public room without a room node", () => {
    const venue = clone();
    venue.devices = venue.devices.filter((d) => d.kind !== "room");
    expect(issuesOf(venue)).toContain('room "gallery" has no room node');
  });

  it("rejects duplicate device ids", () => {
    const venue = clone();
    venue.devices.push({
      kind: "robot",
      id: "guide-1",
      runtime: "twin",
      voice: "af_heart",
      role: "guide",
    });
    expect(issuesOf(venue)).toContain('duplicate device "guide-1"');
  });
});

describe("geometry helpers", () => {
  it("treats the right and bottom edges as outside the rectangle", () => {
    const rect = { x: 0, y: 0, w: 2, h: 2 };
    expect(contains(rect, { x: 1, y: 1 })).toBe(true);
    expect(contains(rect, { x: 2, y: 1 })).toBe(false);
  });

  it("knows which tiles lie on each wall", () => {
    const rect = { x: 0, y: 0, w: 4, h: 3 };
    expect(onWall(rect, "n", { x: 2, y: 0 })).toBe(true);
    expect(onWall(rect, "e", { x: 3, y: 1 })).toBe(true);
    expect(onWall(rect, "s", { x: 1, y: 1 })).toBe(false);
  });

  it("steps a door tile toward its side", () => {
    const door = museum.doors[0];
    expect(door && doorExit(door)).toEqual({ x: 3, y: 24 });
  });
});
