import { centerOf, distance, type Floor, type Point, type WallSlot } from "@museum/venue";
import { between, integer, pick, type Random, weightedPick } from "./random.ts";

export const WALK_SPEED = 1.2;
export const MIN_DWELL_S = 30;
export const MAX_DWELL_S = 120;
export const CROWD_DWELL_S = [300, 600] as const;
export const LOOKS = 8;

interface Stop {
  readonly point: Point;
  readonly dwellS: number;
}

export interface Visitor {
  readonly id: number;
  readonly look: number;
  readonly speed: number;
  position: Point;
  path: Point[];
  stops: Stop[];
  dwellLeftS: number;
  arrivalDwellS: number;
  leaving: boolean;
}

export interface Crossing {
  readonly from: string | null;
  readonly to: string | null;
}

export class Crowd {
  readonly visitors: Visitor[] = [];
  private readonly floor: Floor;
  private readonly slots: ReadonlyMap<string, readonly WallSlot[]>;
  private readonly random: Random;
  private nextId = 0;

  constructor(floor: Floor, slots: ReadonlyMap<string, readonly WallSlot[]>, random: Random) {
    this.floor = floor;
    this.slots = slots;
    this.random = random;
  }

  galleries(): string[] {
    return [...this.slots.keys()].filter((id) => (this.slots.get(id)?.length ?? 0) > 0);
  }

  spawnTourist(): Visitor {
    const galleries = this.galleries();
    const wanted = Math.min(galleries.length, integer(this.random, 2, 4));
    const plan: string[] = [];
    while (plan.length < wanted) {
      const choice = weightedPick(
        this.random,
        galleries.filter((g) => !plan.includes(g)),
        (g) => this.slots.get(g)?.length ?? 1,
      );
      plan.push(choice);
    }
    const stops = plan.flatMap((room) =>
      this.pickStops(room, integer(this.random, 1, 3), MIN_DWELL_S, MAX_DWELL_S),
    );
    return this.spawn(stops);
  }

  spawnGroup(roomId: string, size: number): Visitor[] {
    return Array.from({ length: size }, () =>
      this.spawn(this.pickStops(roomId, integer(this.random, 1, 2), ...CROWD_DWELL_S)),
    );
  }

  sendEveryoneHome(): void {
    for (const visitor of this.visitors) {
      if (visitor.leaving) continue;
      visitor.stops = [];
      visitor.dwellLeftS = 0;
      this.headForExit(visitor);
    }
  }

  step(seconds: number): { crossings: Crossing[]; departed: string[] } {
    const crossings: Crossing[] = [];
    const departed: string[] = [];

    for (const visitor of [...this.visitors]) {
      if (visitor.dwellLeftS > 0) {
        visitor.dwellLeftS = Math.max(0, visitor.dwellLeftS - seconds);
        continue;
      }
      if (visitor.path.length === 0) {
        if (visitor.leaving) {
          const room = this.floor.roomAt(visitor.position)?.id;
          if (room) departed.push(room);
          this.visitors.splice(this.visitors.indexOf(visitor), 1);
          continue;
        }
        this.startNextStop(visitor);
        continue;
      }

      const before = this.floor.roomAt(visitor.position)?.id ?? null;
      visitor.position = advance(visitor, visitor.speed * seconds);
      const after = this.floor.roomAt(visitor.position)?.id ?? null;
      if (before !== after) crossings.push({ from: before, to: after });
    }
    return { crossings, departed };
  }

  private spawn(stops: Stop[]): Visitor {
    const passage = pick(this.random, this.floor.passages());
    const visitor: Visitor = {
      id: this.nextId++,
      look: integer(this.random, 0, LOOKS - 1),
      speed: WALK_SPEED * between(this.random, 0.8, 1.2),
      position: centerOf(passage.at),
      path: [],
      stops,
      dwellLeftS: 0,
      arrivalDwellS: 0,
      leaving: false,
    };
    this.visitors.push(visitor);
    this.startNextStop(visitor);
    return visitor;
  }

  private pickStops(roomId: string, count: number, minDwell: number, maxDwell: number): Stop[] {
    const slots = this.slots.get(roomId) ?? [];
    return Array.from({ length: Math.min(count, slots.length) }, () => {
      const slot = pick(this.random, slots);
      const jitter = { x: between(this.random, -0.4, 0.4), y: between(this.random, -0.4, 0.4) };
      return {
        point: { x: slot.viewing.x + jitter.x, y: slot.viewing.y + jitter.y },
        dwellS: between(this.random, minDwell, maxDwell),
      };
    });
  }

  private startNextStop(visitor: Visitor): void {
    const stop = visitor.stops.shift();
    if (!stop) {
      this.headForExit(visitor);
      return;
    }
    const path = this.floor.findPath(visitor.position, stop.point);
    if (!path) {
      this.startNextStop(visitor);
      return;
    }
    visitor.path = path;
    visitor.arrivalDwellS = stop.dwellS;
  }

  private headForExit(visitor: Visitor): void {
    visitor.leaving = true;
    const exits = this.floor.passages().map((door) => centerOf(door.at));
    const nearest = exits.sort(
      (a, b) => distance(a, visitor.position) - distance(b, visitor.position),
    )[0];
    visitor.path = nearest ? (this.floor.findPath(visitor.position, nearest) ?? []) : [];
  }
}

function advance(visitor: Visitor, budget: number): Point {
  let position = visitor.position;
  let remaining = budget;
  while (remaining > 0 && visitor.path.length > 0) {
    const next = visitor.path[0];
    if (!next) break;
    const gap = distance(position, next);
    if (gap <= remaining) {
      position = next;
      remaining -= gap;
      visitor.path.shift();
    } else {
      position = {
        x: position.x + ((next.x - position.x) * remaining) / gap,
        y: position.y + ((next.y - position.y) * remaining) / gap,
      };
      remaining = 0;
    }
  }
  if (visitor.path.length === 0 && !visitor.leaving) {
    visitor.dwellLeftS = visitor.arrivalDwellS;
    visitor.arrivalDwellS = 0;
  }
  return position;
}
