import {
  centerOf,
  distance,
  type Floor,
  nearestAhead,
  type Point,
  tileOf,
  type WallSlot,
} from "@museum/venue";
import { between, integer, pick, type Random, weightedPick } from "./random.ts";

export const WALK_SPEED = 1.2;
export const MIN_DWELL_S = 30;
export const MAX_DWELL_S = 120;
export const CROWD_DWELL_S = [300, 600] as const;
export const LOOKS = 8;
export const GIVE_WAY_M = 0.9;
export const STEP_ASIDE_WITHIN_M = 2.4;
export const STEP_ASIDE_LANE_M = 0.8;
export const HOLD_BACK_LANE_M = 1.5;
export const STEP_ASIDE_SPEED = 1.6;
export const TOUCH_HURRY = 2;
export const ROBOT_SPACE_M = 0.58;
const AROUND = [0, 0.5, -0.5, 1, -1, 1.5, -1.5, 2.2, -2.2, Math.PI];
const WALL_MARGIN_M = 0.4;
const MAX_SIDESTEP_M = 0.5;

export interface MovingRobot {
  readonly at: Point;
  readonly next: Point | null;
  readonly ahead?: Point | undefined;
}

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
  touching: { readonly exhibitId: string; reported: boolean } | null;
}

export const TOUCHING_DWELL_S = 3600;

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

  keepOff(robots: readonly Point[]): void {
    for (const visitor of this.visitors) {
      for (const robot of robots) {
        const gap = distance(visitor.position, robot);
        if (gap >= ROBOT_SPACE_M) continue;
        const { x, y } = visitor.position;
        const angle = gap < 1e-6 ? 0 : Math.atan2(y - robot.y, x - robot.x);
        const spot = AROUND.map((swing) => ({
          x: robot.x + Math.cos(angle + swing) * ROBOT_SPACE_M,
          y: robot.y + Math.sin(angle + swing) * ROBOT_SPACE_M,
        })).find((candidate) => this.standable(candidate));
        if (spot) visitor.position = spot;
      }
    }
  }

  step(
    seconds: number,
    robots: readonly MovingRobot[] = [],
  ): { crossings: Crossing[]; departed: string[] } {
    const crossings: Crossing[] = [];
    const departed: string[] = [];
    const bodies = robots.flatMap((robot) => (robot.ahead ? [robot.at, robot.ahead] : [robot.at]));

    for (const visitor of [...this.visitors]) {
      const toTouch = visitor.touching !== null;
      if (!toTouch && this.stepAside(visitor, robots, seconds)) continue;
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

      const next = visitor.path[0];
      const givesWay =
        !toTouch &&
        next !== undefined &&
        nearestAhead(visitor.position, next, bodies, GIVE_WAY_M) !== null;
      if (givesWay) continue;
      const before = this.floor.roomAt(visitor.position)?.id ?? null;
      visitor.position = advance(visitor, visitor.speed * (toTouch ? TOUCH_HURRY : 1) * seconds);
      const after = this.floor.roomAt(visitor.position)?.id ?? null;
      if (before !== after) crossings.push({ from: before, to: after });
    }
    return { crossings, departed };
  }

  private stepAside(visitor: Visitor, robots: readonly MovingRobot[], seconds: number): boolean {
    for (const { at, next, ahead } of robots) {
      if (!next || distance(at, visitor.position) > STEP_ASIDE_WITHIN_M) continue;
      const length = distance(at, next);
      if (length < 1e-6) continue;
      const ux = (next.x - at.x) / length;
      const uy = (next.y - at.y) / length;
      const vx = visitor.position.x - at.x;
      const vy = visitor.position.y - at.y;
      const side = vy * ux - vx * uy;
      if (vx * ux + vy * uy < 0) continue;
      if (Math.abs(side) > STEP_ASIDE_LANE_M) {
        if (ahead && Math.abs(side) <= HOLD_BACK_LANE_M) return true;
        continue;
      }
      const step = Math.min(MAX_SIDESTEP_M, STEP_ASIDE_SPEED * seconds);
      const away = side >= 0 ? 1 : -1;
      for (const sign of [away, -away]) {
        const spot = {
          x: visitor.position.x - uy * sign * step,
          y: visitor.position.y + ux * sign * step,
        };
        if (!this.standable(spot)) continue;
        visitor.position = spot;
        return true;
      }
    }
    return false;
  }

  private standable(point: Point): boolean {
    const inside = [-WALL_MARGIN_M, WALL_MARGIN_M].every(
      (m) =>
        this.floor.roomAt({ x: point.x + m, y: point.y }) &&
        this.floor.roomAt({ x: point.x, y: point.y + m }),
    );
    return inside && !this.floor.blocked(tileOf(point));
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
      touching: null,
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

  goTouch(visitor: Visitor, exhibitId: string, spot: Point): boolean {
    const path = this.floor.findPath(visitor.position, spot);
    if (!path) return false;
    visitor.path = path;
    visitor.dwellLeftS = 0;
    visitor.arrivalDwellS = TOUCHING_DWELL_S;
    visitor.touching = { exhibitId, reported: false };
    return true;
  }

  stepBack(visitor: Visitor): void {
    visitor.touching = null;
    visitor.dwellLeftS = 0;
    this.startNextStop(visitor);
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
