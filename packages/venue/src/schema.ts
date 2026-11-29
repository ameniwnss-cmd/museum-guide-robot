import { Id } from "@museum/protocol";
import { z } from "zod";

const Tile = z.object({ x: z.int().nonnegative(), y: z.int().nonnegative() });

const Rect = z.object({
  x: z.int().nonnegative(),
  y: z.int().nonnegative(),
  w: z.int().positive(),
  h: z.int().positive(),
});

export const Climate = z.enum(["none", "paintings"]);
export const Side = z.enum(["n", "s", "e", "w"]);

export const REST_OF_MUSEUM = "rest-of-museum";

const Room = z.object({
  id: Id,
  name: z.string().min(1),
  theme: z.string().min(1),
  public: z.boolean(),
  capacity: z.int().nonnegative(),
  climate: Climate,
  bounds: Rect,
});

const Door = z.object({
  id: Id,
  at: Tile,
  side: Side,
  from: Id,
  to: z.union([Id, z.literal(REST_OF_MUSEUM)]),
});

const Exhibit = z.object({
  id: Id,
  artworkId: z.int().positive(),
  roomId: Id,
  wall: Side,
  at: Tile,
  viewing: Tile,
});

const Furniture = z.object({
  id: Id,
  kind: z.enum(["bench"]),
  bounds: Rect,
});

const Runtime = z.enum(["wokwi", "twin"]);
export const RobotRole = z.enum(["guide", "usher"]);

const Station = z.object({ id: Id, roomId: Id, at: Tile });

const Device = z.discriminatedUnion("kind", [
  z.object({
    kind: z.literal("robot"),
    id: Id,
    runtime: Runtime,
    voice: z.string().regex(/^[a-z]{2}_[a-z]+$/),
    role: RobotRole,
  }),
  z.object({ kind: z.literal("artwork"), id: Id, runtime: Runtime, roomId: Id, exhibitId: Id }),
  z.object({
    kind: z.literal("room"),
    id: Id,
    runtime: Runtime,
    roomId: Id,
    doorIds: z.array(Id),
  }),
]);

const VenueShape = z.object({
  name: z.string().min(1),
  grid: z.object({ width: z.int().positive(), height: z.int().positive() }),
  source: z.string().min(1),
  rooms: z.array(Room).min(1),
  doors: z.array(Door),
  exhibits: z.array(Exhibit),
  furniture: z.array(Furniture),
  dock: z.object({ id: Id, roomId: Id, at: Tile }),
  stations: z.array(Station),
  devices: z.array(Device),
});

export type Tile = z.infer<typeof Tile>;
export type Rect = z.infer<typeof Rect>;
export type Climate = z.infer<typeof Climate>;
export type Side = z.infer<typeof Side>;
export type Room = z.infer<typeof Room>;
export type Door = z.infer<typeof Door>;
export type Exhibit = z.infer<typeof Exhibit>;
export type Furniture = z.infer<typeof Furniture>;
export type Device = z.infer<typeof Device>;
export type Station = z.infer<typeof Station>;
export type RobotRole = z.infer<typeof RobotRole>;
export type Venue = z.infer<typeof VenueShape>;

const STEP = { n: { x: 0, y: -1 }, s: { x: 0, y: 1 }, e: { x: 1, y: 0 }, w: { x: -1, y: 0 } };

export function contains(rect: Rect, tile: Tile): boolean {
  return (
    tile.x >= rect.x && tile.x < rect.x + rect.w && tile.y >= rect.y && tile.y < rect.y + rect.h
  );
}

function overlaps(a: Rect, b: Rect): boolean {
  return a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;
}

export function doorExit(door: Door): Tile {
  const step = STEP[door.side];
  return { x: door.at.x + step.x, y: door.at.y + step.y };
}

export function onWall(rect: Rect, side: Side, tile: Tile): boolean {
  if (!contains(rect, tile)) return false;
  switch (side) {
    case "n":
      return tile.y === rect.y;
    case "s":
      return tile.y === rect.y + rect.h - 1;
    case "w":
      return tile.x === rect.x;
    case "e":
      return tile.x === rect.x + rect.w - 1;
  }
}

function duplicates(ids: readonly (string | number)[]): string[] {
  return [...new Set(ids.filter((id, i) => ids.indexOf(id) !== i).map(String))];
}

export const Venue = VenueShape.superRefine((venue, ctx) => {
  const issue = (message: string) => ctx.addIssue({ code: "custom", message });
  const rooms = new Map(venue.rooms.map((room) => [room.id, room]));
  const doors = new Map(venue.doors.map((door) => [door.id, door]));
  const grid: Rect = { x: 0, y: 0, w: venue.grid.width, h: venue.grid.height };
  const blocked = (tile: Tile) => venue.furniture.some((f) => contains(f.bounds, tile));

  for (const id of duplicates(venue.rooms.map((r) => r.id))) issue(`duplicate room "${id}"`);
  for (const id of duplicates(venue.doors.map((d) => d.id))) issue(`duplicate door "${id}"`);
  for (const id of duplicates(venue.devices.map((d) => d.id))) issue(`duplicate device "${id}"`);
  const places = [
    ...venue.rooms.map((r) => r.id),
    ...venue.exhibits.map((e) => e.id),
    venue.dock.id,
    ...venue.stations.map((s) => s.id),
  ];
  for (const id of duplicates(places)) issue(`duplicate place "${id}"`);
  for (const id of duplicates(venue.exhibits.map((e) => e.artworkId))) {
    issue(`artwork ${id} is hung twice`);
  }

  venue.rooms.forEach((room, i) => {
    const { x, y, w, h } = room.bounds;
    if (x + w > grid.w || y + h > grid.h) issue(`room "${room.id}" extends past the grid`);
    for (const other of venue.rooms.slice(i + 1)) {
      if (overlaps(room.bounds, other.bounds))
        issue(`rooms "${room.id}" and "${other.id}" overlap`);
    }
  });

  for (const door of venue.doors) {
    const from = rooms.get(door.from);
    if (!from) {
      issue(`door "${door.id}" starts in unknown room "${door.from}"`);
      continue;
    }
    if (!contains(from.bounds, door.at)) issue(`door "${door.id}" is not inside "${from.id}"`);
    const exit = doorExit(door);
    if (door.to === REST_OF_MUSEUM) {
      if (contains(grid, exit)) issue(`door "${door.id}" does not lead out of the mapped area`);
      continue;
    }
    const to = rooms.get(door.to);
    if (!to) issue(`door "${door.id}" leads to unknown room "${door.to}"`);
    else if (!contains(to.bounds, exit)) issue(`door "${door.id}" does not open into "${to.id}"`);
  }

  for (const exhibit of venue.exhibits) {
    const room = rooms.get(exhibit.roomId);
    if (!room) {
      issue(`exhibit "${exhibit.id}" is in unknown room "${exhibit.roomId}"`);
      continue;
    }
    if (!onWall(room.bounds, exhibit.wall, exhibit.at)) {
      issue(`exhibit "${exhibit.id}" is not on the ${exhibit.wall} wall of "${room.id}"`);
    }
    if (!contains(room.bounds, exhibit.viewing) || blocked(exhibit.viewing)) {
      issue(`exhibit "${exhibit.id}" cannot be viewed from its viewing spot`);
    }
  }

  for (const piece of venue.furniture) {
    const tiles = [
      { x: piece.bounds.x, y: piece.bounds.y },
      { x: piece.bounds.x + piece.bounds.w - 1, y: piece.bounds.y + piece.bounds.h - 1 },
    ];
    if (!venue.rooms.some((room) => tiles.every((tile) => contains(room.bounds, tile)))) {
      issue(`furniture "${piece.id}" is not inside a room`);
    }
  }

  const dockRoom = rooms.get(venue.dock.roomId);
  if (!dockRoom) issue(`dock is in unknown room "${venue.dock.roomId}"`);
  else if (!contains(dockRoom.bounds, venue.dock.at) || blocked(venue.dock.at)) {
    issue("dock is outside its room");
  }

  for (const station of venue.stations) {
    const room = rooms.get(station.roomId);
    if (!room || !contains(room.bounds, station.at) || blocked(station.at)) {
      issue(`station "${station.id}" is not a free spot in its room`);
    }
  }

  const exhibitIds = new Set(venue.exhibits.map((e) => e.id));
  const roomNodes = new Map<string, number>();
  for (const device of venue.devices) {
    if (device.kind === "robot") continue;
    if (device.kind === "artwork" && !exhibitIds.has(device.exhibitId)) {
      issue(`device "${device.id}" watches unknown exhibit "${device.exhibitId}"`);
    }
    if (!rooms.has(device.roomId)) {
      issue(`device "${device.id}" is in unknown room "${device.roomId}"`);
      continue;
    }
    if (device.kind !== "room") continue;
    roomNodes.set(device.roomId, (roomNodes.get(device.roomId) ?? 0) + 1);
    for (const doorId of device.doorIds) {
      const door = doors.get(doorId);
      if (!door) issue(`device "${device.id}" watches unknown door "${doorId}"`);
      else if (door.from !== device.roomId && door.to !== device.roomId) {
        issue(`device "${device.id}" watches door "${doorId}" outside its room`);
      }
    }
  }
  for (const room of venue.rooms) {
    if (room.public && !roomNodes.has(room.id)) issue(`room "${room.id}" has no room node`);
  }
});
