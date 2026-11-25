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

export const REST_OF_MUSEUM = "rest-of-museum";

const AicGallery = z.object({
  galleryId: z.int().positive(),
  title: z.string().min(1),
  latitude: z.number().min(-90).max(90),
  longitude: z.number().min(-180).max(180),
});

const Room = z.object({
  id: Id,
  name: z.string().min(1),
  theme: z.string().min(1),
  public: z.boolean(),
  capacity: z.int().nonnegative(),
  climate: Climate,
  bounds: Rect,
  aic: AicGallery.nullable(),
});

const Door = z.object({
  id: Id,
  at: Tile,
  side: z.enum(["n", "s", "e", "w"]),
  from: Id,
  to: z.union([Id, z.literal(REST_OF_MUSEUM)]),
  approximate: z.boolean(),
});

const Runtime = z.enum(["wokwi", "twin"]);

const Device = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("robot"), id: Id, runtime: Runtime }),
  z.object({ kind: z.literal("artwork"), id: Id, runtime: Runtime, roomId: Id }),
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
  dock: z.object({ roomId: Id, at: Tile }),
  devices: z.array(Device),
});

export type Tile = z.infer<typeof Tile>;
export type Rect = z.infer<typeof Rect>;
export type Climate = z.infer<typeof Climate>;
export type AicGallery = z.infer<typeof AicGallery>;
export type Room = z.infer<typeof Room>;
export type Door = z.infer<typeof Door>;
export type Device = z.infer<typeof Device>;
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

function duplicates(ids: readonly string[]): string[] {
  return [...new Set(ids.filter((id, i) => ids.indexOf(id) !== i))];
}

export const Venue = VenueShape.superRefine((venue, ctx) => {
  const issue = (message: string) => ctx.addIssue({ code: "custom", message });
  const rooms = new Map(venue.rooms.map((room) => [room.id, room]));
  const doors = new Map(venue.doors.map((door) => [door.id, door]));
  const grid: Rect = { x: 0, y: 0, w: venue.grid.width, h: venue.grid.height };

  for (const id of duplicates(venue.rooms.map((r) => r.id))) issue(`duplicate room "${id}"`);
  for (const id of duplicates(venue.doors.map((d) => d.id))) issue(`duplicate door "${id}"`);
  for (const id of duplicates(venue.devices.map((d) => d.id))) issue(`duplicate device "${id}"`);
  const galleryIds = venue.rooms.flatMap((r) => (r.aic ? [String(r.aic.galleryId)] : []));
  for (const id of duplicates(galleryIds)) issue(`two rooms map to AIC gallery ${id}`);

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

  const dockRoom = rooms.get(venue.dock.roomId);
  if (!dockRoom) issue(`dock is in unknown room "${venue.dock.roomId}"`);
  else if (!contains(dockRoom.bounds, venue.dock.at)) issue("dock is outside its room");

  const roomNodes = new Map<string, number>();
  for (const device of venue.devices) {
    if (device.kind === "robot") continue;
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
    if (!room.public) continue;
    const count = roomNodes.get(room.id) ?? 0;
    if (count !== 1) issue(`room "${room.id}" needs exactly one room node, found ${count}`);
  }
});
