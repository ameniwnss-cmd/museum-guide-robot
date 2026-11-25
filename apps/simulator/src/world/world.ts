import {
  type Fault,
  type FaultRequest,
  LASTING_FAULTS,
  type Runtime,
  type WorldSnapshot,
} from "@museum/api-contract";
import type { Floor, Point, WallSlot } from "@museum/venue";
import { type ClimateState, lightLevel, SETPOINT, stepClimate } from "./climate.ts";
import { poisson, type Random } from "./random.ts";
import { Crowd } from "./visitors.ts";

export const OPENING_MINUTES = 10 * 60;
export const CLOSING_MINUTES = 17 * 60;
export const CROWD_SIZE = 30;
export const MAX_VISITORS = 400;

export const WINDOW_FACTORS: Readonly<Record<string, number>> = {
  "gallery-201": 0.1,
  "gallery-243": 0.25,
};

export interface WorldRobot {
  readonly id: string;
  readonly runtime: Runtime;
  position(): Point;
  state(): string;
  target(): string | null;
}

export interface WorldOptions {
  readonly floor: Floor;
  readonly paintings: ReadonlyMap<string, number>;
  readonly random: Random;
  readonly speed: number;
  readonly startClockMinutes: number;
  readonly skipClosedHours?: boolean;
}

export interface Reading {
  readonly temperatureC: number;
  readonly humidityPct: number;
  readonly lux: number;
}

export function arrivalsPerMinute(clockMinutes: number): number {
  const hours = clockMinutes / 60;
  return 0.4 + 2.2 * Math.exp(-((hours - 14) ** 2) / (2 * 1.6 ** 2));
}

export const isOpen = (clockMinutes: number) =>
  clockMinutes >= OPENING_MINUTES && clockMinutes < CLOSING_MINUTES;

export class World {
  readonly floor: Floor;
  readonly crowd: Crowd;
  readonly slots: ReadonlyMap<string, readonly WallSlot[]>;
  readonly speed: number;
  readonly skipClosedHours: boolean;
  clockMinutes: number;
  private readonly random: Random;
  private readonly climates = new Map<string, ClimateState>();
  private readonly counts = new Map<string, { entries: number; exits: number }>();
  private readonly robots = new Map<string, WorldRobot>();
  private readonly touched: string[] = [];
  private faults: Fault[] = [];
  private nextFaultId = 1;
  private wasOpen: boolean;

  constructor(options: WorldOptions) {
    this.floor = options.floor;
    this.random = options.random;
    this.speed = options.speed;
    this.skipClosedHours = options.skipClosedHours ?? false;
    this.clockMinutes = options.startClockMinutes;
    this.wasOpen = isOpen(this.clockMinutes);
    this.slots = new Map(
      [...options.paintings].map(([room, count]) => [room, options.floor.wallSlots(room, count)]),
    );
    this.crowd = new Crowd(options.floor, this.slots, options.random);
    for (const room of options.floor.venue.rooms) {
      this.climates.set(room.id, { ...SETPOINT });
      this.counts.set(room.id, { entries: 0, exits: 0 });
    }
  }

  get open(): boolean {
    return isOpen(this.clockMinutes);
  }

  addRobot(robot: WorldRobot): void {
    this.robots.set(robot.id, robot);
  }

  step(realSeconds: number): void {
    const simSeconds = realSeconds * this.speed;
    const minutes = simSeconds / 60;
    this.clockMinutes = (this.clockMinutes + minutes) % 1440;

    if (this.open && this.crowd.visitors.length < MAX_VISITORS) {
      const arrivals = poisson(this.random, arrivalsPerMinute(this.clockMinutes) * minutes);
      for (let i = 0; i < arrivals; i++) this.count(this.crowd.spawnTourist().position, "entries");
    }
    if (this.wasOpen && !this.open) this.crowd.sendEveryoneHome();
    if (this.skipClosedHours && !this.open && this.crowd.visitors.length === 0) {
      this.clockMinutes = OPENING_MINUTES;
    }
    this.wasOpen = this.open;

    const { crossings, departed } = this.crowd.step(simSeconds);
    for (const { from, to } of crossings) {
      if (from) this.bump(from, "exits");
      if (to) this.bump(to, "entries");
    }
    for (const room of departed) this.bump(room, "exits");

    for (const [roomId, climate] of this.climates) {
      this.climates.set(
        roomId,
        stepClimate(climate, {
          minutes,
          visitors: this.occupancy(roomId),
          hvacFailed: this.hasFault("hvac-failure", roomId),
        }),
      );
    }
  }

  occupancy(roomId: string): number {
    return this.crowd.visitors.filter((v) => this.floor.roomAt(v.position)?.id === roomId).length;
  }

  doorCounts(roomId: string): { entries: number; exits: number } {
    return { ...(this.counts.get(roomId) ?? { entries: 0, exits: 0 }) };
  }

  reading(roomId: string): Reading {
    const climate = this.climates.get(roomId) ?? { ...SETPOINT };
    return {
      ...climate,
      lux: lightLevel(
        this.clockMinutes,
        this.open,
        WINDOW_FACTORS[roomId] ?? 0,
        this.hasFault("sunlight", roomId),
      ),
    };
  }

  takeTouches(roomId: string): number {
    const count = this.touched.filter((id) => id === roomId).length;
    for (let i = this.touched.length - 1; i >= 0; i--) {
      if (this.touched[i] === roomId) this.touched.splice(i, 1);
    }
    return count;
  }

  addFault(request: FaultRequest, nowMs: number): Fault | null {
    this.floor.room(request.roomId);
    if (request.kind === "touch") {
      this.touched.push(request.roomId);
      return null;
    }
    if (request.kind === "crowd") {
      for (const visitor of this.crowd.spawnGroup(request.roomId, CROWD_SIZE)) {
        this.count(visitor.position, "entries");
      }
      return null;
    }
    const existing = this.faults.find(
      (f) => f.kind === request.kind && f.roomId === request.roomId,
    );
    if (existing) return existing;
    const fault: Fault = { id: this.nextFaultId++, ...request, startedMs: nowMs };
    this.faults.push(fault);
    return fault;
  }

  removeFault(id: number): boolean {
    const before = this.faults.length;
    this.faults = this.faults.filter((fault) => fault.id !== id);
    return this.faults.length < before;
  }

  activeFaults(): readonly Fault[] {
    return this.faults;
  }

  snapshot(nowMs: number): WorldSnapshot {
    return {
      ts: nowMs,
      speed: this.speed,
      clockMinutes: this.clockMinutes,
      open: this.open,
      robots: [...this.robots.values()].map((robot) => {
        const position = robot.position();
        return {
          id: robot.id,
          runtime: robot.runtime,
          x: position.x,
          y: position.y,
          state: robot.state(),
          roomId: this.floor.roomAt(position)?.id ?? null,
          target: robot.target(),
        };
      }),
      visitors: this.crowd.visitors.map((v) => ({
        id: v.id,
        look: v.look,
        x: v.position.x,
        y: v.position.y,
      })),
      rooms: this.floor.venue.rooms.map((room) => ({
        id: room.id,
        ...this.reading(room.id),
        visitors: this.occupancy(room.id),
      })),
      faults: [...this.faults],
    };
  }

  private hasFault(kind: Fault["kind"], roomId: string): boolean {
    return (
      LASTING_FAULTS.has(kind) && this.faults.some((f) => f.kind === kind && f.roomId === roomId)
    );
  }

  private count(position: Point, field: "entries" | "exits"): void {
    const room = this.floor.roomAt(position)?.id;
    if (room) this.bump(room, field);
  }

  private bump(roomId: string, field: "entries" | "exits"): void {
    const counts = this.counts.get(roomId);
    if (counts) counts[field]++;
  }
}
