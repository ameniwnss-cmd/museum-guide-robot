import {
  contains,
  type Door,
  doorExit,
  REST_OF_MUSEUM,
  type Room,
  type Tile,
  type Venue,
} from "./schema.ts";

export interface Point {
  readonly x: number;
  readonly y: number;
}

export type WallSide = "n" | "e" | "s" | "w";

export interface WallSlot {
  readonly tile: Tile;
  readonly side: WallSide;
  readonly viewing: Point;
}

const NEIGHBOURS = [
  { x: 0, y: -1 },
  { x: 1, y: 0 },
  { x: 0, y: 1 },
  { x: -1, y: 0 },
] as const;

const INWARD: Record<WallSide, Point> = {
  n: { x: 0, y: 1 },
  e: { x: -1, y: 0 },
  s: { x: 0, y: -1 },
  w: { x: 1, y: 0 },
};

export const BEACON_ROOT_DBM = -35;
export const BEACON_SLOPE_DB = 30;
export const WALL_LOSS_DB = 12;
export const MIN_RSSI_DBM = -100;

export const centerOf = (tile: Tile): Point => ({ x: tile.x + 0.5, y: tile.y + 0.5 });
export const tileOf = (point: Point): Tile => ({ x: Math.floor(point.x), y: Math.floor(point.y) });
export const distance = (a: Point, b: Point) => Math.hypot(a.x - b.x, a.y - b.y);

const tileKey = (tile: Tile) => `${tile.x},${tile.y}`;
const sameTile = (a: Tile, b: Tile) => a.x === b.x && a.y === b.y;

export class Floor {
  readonly venue: Venue;
  private readonly rooms: Map<string, Room>;
  private readonly openings = new Set<string>();

  constructor(venue: Venue) {
    this.venue = venue;
    this.rooms = new Map(venue.rooms.map((room) => [room.id, room]));
    for (const door of venue.doors) {
      if (door.to === REST_OF_MUSEUM) continue;
      const exit = doorExit(door);
      this.openings.add(`${tileKey(door.at)}|${tileKey(exit)}`);
      this.openings.add(`${tileKey(exit)}|${tileKey(door.at)}`);
    }
  }

  room(id: string): Room {
    const room = this.rooms.get(id);
    if (!room) throw new Error(`Unknown room "${id}"`);
    return room;
  }

  roomAt(point: Point): Room | undefined {
    const tile = tileOf(point);
    return this.venue.rooms.find((room) => contains(room.bounds, tile));
  }

  center(roomId: string): Point {
    const { x, y, w, h } = this.room(roomId).bounds;
    return { x: x + w / 2, y: y + h / 2 };
  }

  passages(): readonly Door[] {
    return this.venue.doors.filter((door) => door.to === REST_OF_MUSEUM);
  }

  passable(a: Tile, b: Tile): boolean {
    const from = this.roomAt(centerOf(a));
    const to = this.roomAt(centerOf(b));
    if (!from || !to) return false;
    return from.id === to.id || this.openings.has(`${tileKey(a)}|${tileKey(b)}`);
  }

  findPath(from: Point, to: Point): Point[] | null {
    const start = tileOf(from);
    const goal = tileOf(to);
    if (!this.roomAt(from) || !this.roomAt(to)) return null;
    if (sameTile(start, goal)) return [to];

    const cameFrom = new Map<string, Tile>();
    const cost = new Map<string, number>([[tileKey(start), 0]]);
    const open: { tile: Tile; priority: number }[] = [{ tile: start, priority: 0 }];
    const estimate = (tile: Tile) => Math.abs(tile.x - goal.x) + Math.abs(tile.y - goal.y);

    while (open.length > 0) {
      open.sort((a, b) => a.priority - b.priority);
      const current = open.shift();
      if (!current) break;
      if (sameTile(current.tile, goal)) {
        const tiles: Tile[] = [];
        let step: Tile | undefined = goal;
        while (step && !sameTile(step, start)) {
          tiles.unshift(step);
          step = cameFrom.get(tileKey(step));
        }
        const path = tiles.map(centerOf);
        path[path.length - 1] = to;
        return path;
      }
      const currentCost = cost.get(tileKey(current.tile)) ?? 0;
      for (const offset of NEIGHBOURS) {
        const next = { x: current.tile.x + offset.x, y: current.tile.y + offset.y };
        if (!this.passable(current.tile, next)) continue;
        const nextCost = currentCost + 1;
        const key = tileKey(next);
        if (nextCost >= (cost.get(key) ?? Number.POSITIVE_INFINITY)) continue;
        cost.set(key, nextCost);
        cameFrom.set(key, current.tile);
        open.push({ tile: next, priority: nextCost + estimate(next) });
      }
    }
    return null;
  }

  wallSlots(roomId: string, count: number): WallSlot[] {
    if (count <= 0) return [];
    const { x, y, w, h } = this.room(roomId).bounds;
    const blocked = new Set<string>();
    for (const door of this.venue.doors) {
      for (const tile of [door.at, doorExit(door)]) {
        for (let d = -1; d <= 1; d++) {
          blocked.add(tileKey({ x: tile.x + d, y: tile.y }));
          blocked.add(tileKey({ x: tile.x, y: tile.y + d }));
        }
      }
    }

    const candidates: { tile: Tile; side: WallSide }[] = [];
    for (let i = x + 1; i <= x + w - 2; i++) candidates.push({ tile: { x: i, y }, side: "n" });
    for (let j = y + 1; j <= y + h - 2; j++)
      candidates.push({ tile: { x: x + w - 1, y: j }, side: "e" });
    for (let i = x + w - 2; i >= x + 1; i--)
      candidates.push({ tile: { x: i, y: y + h - 1 }, side: "s" });
    for (let j = y + h - 2; j >= y + 1; j--) candidates.push({ tile: { x, y: j }, side: "w" });
    const free = candidates.filter((c) => !blocked.has(tileKey(c.tile)));
    if (free.length < count) {
      throw new Error(`Room "${roomId}" has ${free.length} wall slots, ${count} needed`);
    }

    return Array.from({ length: count }, (_, i) => {
      const slot = free[Math.floor(((i + 0.5) * free.length) / count)];
      if (!slot) throw new Error("slot index out of range");
      const inward = INWARD[slot.side];
      const middle = centerOf(slot.tile);
      return {
        tile: slot.tile,
        side: slot.side,
        viewing: { x: middle.x + inward.x * 1.5, y: middle.y + inward.y * 1.5 },
      };
    });
  }

  beaconRssi(point: Point): Record<string, number> {
    const here = this.roomAt(point)?.id;
    const readings: Record<string, number> = {};
    for (const room of this.venue.rooms) {
      const loss = here === room.id ? 0 : WALL_LOSS_DB;
      const rssi =
        BEACON_ROOT_DBM -
        BEACON_SLOPE_DB * Math.log10(1 + distance(point, this.center(room.id))) -
        loss;
      if (rssi >= MIN_RSSI_DBM) readings[room.id] = Math.round(rssi);
    }
    return readings;
  }
}
