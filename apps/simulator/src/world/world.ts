import {
  type Fault,
  type FaultRequest,
  LASTING_FAULTS,
  type Runtime,
  type WorldSnapshot,
} from "@museum/api-contract";
import { centerOf, distance, type Floor, type Point, type WallSlot } from "@museum/venue";
import { type ClimateState, lightLevel, SETPOINT, stepClimate } from "./climate.ts";
import { poisson, type Random } from "./random.ts";
import { Crowd } from "./visitors.ts";

export const OPENING_MINUTES = 10 * 60;
export const CLOSING_MINUTES = 17 * 60;
export const CROWD_SIZE = 30;
export const MAX_VISITORS = 400;
export const PATIENCE_S = 420;
export const AT_POST_M = 1;
export const GREETING_S = 4;
export const ADMIT_EVERY_S = 0.6;
export const REFUSED_PATIENCE_S = 25;
export const STEP_BACK_WITHIN_M = 4;
export const STEP_BACK_AFTER_S = 2.5;
export const TOUCH_REACH_M = 0.55;

export interface Usher {
  readonly robotId: string;
  readonly post: Point;
}

interface Waiting {
  readonly roomId: string;
  readonly group: boolean;
  waitedS: number;
  refusedS: number;
}

export interface Assist {
  climate: boolean;
  blinds: boolean;
}

export const WINDOW_FACTORS: Readonly<Record<string, number>> = {
  gallery: 0.15,
};

export interface WorldRobot {
  readonly id: string;
  readonly runtime: Runtime;
  position(): Point;
  next?(): Point | null;
  facing?(): number;
  reportedAt?(): Point | undefined;
  waiting?(): boolean;
  sensorCm?(): number | null;
  state(): string;
  target(): string | null;
}

export interface WorldOptions {
  readonly floor: Floor;
  readonly random: Random;
  readonly speed: number;
  readonly startClockMinutes: number;
  readonly skipClosedHours?: boolean;
  readonly usher?: Usher;
  readonly touchable?: readonly string[];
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
  countsSince = 0;
  private wasOpen: boolean;
  private waiting: Waiting[] = [];
  private greetedS = 0;
  private sinceAdmitS = 0;
  private readonly confronted = new Map<number, number>();
  private readonly assists = new Map<string, Assist>();
  private readonly usher: Usher | null;
  private readonly touchable: readonly string[];

  constructor(options: WorldOptions) {
    this.floor = options.floor;
    this.random = options.random;
    this.speed = options.speed;
    this.skipClosedHours = options.skipClosedHours ?? false;
    this.clockMinutes = options.startClockMinutes;
    this.wasOpen = isOpen(this.clockMinutes);
    this.usher = options.usher ?? null;
    this.touchable = options.touchable ?? [];
    this.slots = new Map(
      options.floor.venue.rooms
        .filter((room) => room.public)
        .map((room) => [room.id, options.floor.exhibitSlots(room.id)]),
    );
    this.crowd = new Crowd(options.floor, this.slots, options.random);
    for (const room of options.floor.venue.rooms) {
      this.climates.set(room.id, { ...SETPOINT });
      this.counts.set(room.id, { entries: 0, exits: 0 });
      this.assists.set(room.id, { climate: false, blinds: false });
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
      for (let i = 0; i < arrivals; i++) this.arrive(false);
    }
    this.admitWaiting(simSeconds);
    if (this.wasOpen && !this.open) {
      this.crowd.sendEveryoneHome();
      this.waiting = [];
    }
    if (this.skipClosedHours && !this.open && this.crowd.visitors.length === 0) {
      this.clockMinutes = OPENING_MINUTES;
    }
    this.wasOpen = this.open;

    const robots = [...this.robots.values()]
      .filter((robot) => robot.state() === "moving")
      .map((robot) => ({
        at: robot.position(),
        next: robot.next?.() ?? null,
        ahead: robot.reportedAt?.(),
      }));
    const { crossings, departed } = this.crowd.step(simSeconds, robots);
    this.crowd.keepOff(
      [...this.robots.values()]
        .filter((robot) => robot.state() !== "moving")
        .map((robot) => robot.position()),
    );
    for (const { from, to } of crossings) {
      if (from) this.bump(from, "exits");
      if (to) this.bump(to, "entries");
    }
    for (const room of departed) this.bump(room, "exits");
    this.watchTouchers(simSeconds);

    for (const [roomId, climate] of this.climates) {
      this.climates.set(
        roomId,
        stepClimate(climate, {
          minutes,
          visitors: this.occupancy(roomId),
          hvacFailed: this.hasFault("hvac-failure", roomId) && !this.assists.get(roomId)?.climate,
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
    const blinds = this.assists.get(roomId)?.blinds ?? false;
    return {
      ...climate,
      lux: lightLevel(
        this.clockMinutes,
        this.open,
        blinds ? 0 : (WINDOW_FACTORS[roomId] ?? 0),
        this.hasFault("sunlight", roomId) && !blinds,
      ),
    };
  }

  takeTouches(exhibitId: string): number {
    const count = this.touched.filter((id) => id === exhibitId).length;
    for (let i = this.touched.length - 1; i >= 0; i--) {
      if (this.touched[i] === exhibitId) this.touched.splice(i, 1);
    }
    return count;
  }

  setAssist(roomId: string, mode: keyof Assist, on: boolean): boolean {
    const assist = this.assists.get(roomId);
    if (!assist) return false;
    assist[mode] = on;
    return true;
  }

  queueLength(roomId: string): number {
    return this.waiting.filter((w) => w.roomId === roomId).length;
  }

  building(roomId: string) {
    return {
      waiting: this.queueLength(roomId),
      group: this.waiting.filter((w) => w.roomId === roomId && w.group).length,
      hvacFault: this.hasFault("hvac-failure", roomId),
      assist: { ...(this.assists.get(roomId) ?? { climate: false, blinds: false }) },
    };
  }

  private onDuty(): WorldRobot | null {
    const usher = this.usher && this.robots.get(this.usher.robotId);
    return usher && usher.state() !== "offline" ? usher : null;
  }

  guarded(): boolean {
    const usher = this.onDuty();
    if (!usher || !this.usher) return false;
    return distance(usher.position(), this.usher.post) <= AT_POST_M;
  }

  canEnter(roomId: string): boolean {
    return !this.onDuty() || this.hasSpace(roomId);
  }

  hasSpace(roomId: string): boolean {
    const room = this.floor.venue.rooms.find((r) => r.id === roomId);
    return !room || this.occupancy(roomId) < room.capacity;
  }

  resetVisitors(): void {
    this.crowd.visitors.length = 0;
    this.waiting = [];
    this.touched.length = 0;
    this.confronted.clear();
    this.greetedS = 0;
    for (const id of this.counts.keys()) this.counts.set(id, { entries: 0, exits: 0 });
    this.countsSince++;
  }

  private entrance(): string | null {
    const door = this.floor.passages()[0];
    return door ? (this.floor.roomAt(centerOf(door.at))?.id ?? null) : null;
  }

  private arrive(group: boolean): void {
    const roomId = this.entrance();
    if (!roomId) return;
    const held = group && this.onDuty() !== null;
    if (!held && this.waiting.length === 0 && this.canEnter(roomId)) this.enter(roomId, group);
    else this.waiting.push({ roomId, group, waitedS: 0, refusedS: 0 });
  }

  private enter(roomId: string, group: boolean): void {
    const visitor = group ? this.crowd.spawnGroup(roomId, 1)[0] : this.crowd.spawnTourist();
    if (visitor) this.count(visitor.position, "entries");
  }

  private admitWaiting(seconds: number): void {
    const guarded = this.guarded();
    for (const waiting of this.waiting) {
      waiting.waitedS += seconds;
      if (waiting.group && guarded && this.greetedS >= GREETING_S) {
        waiting.refusedS = this.canEnter(waiting.roomId) ? 0 : waiting.refusedS + seconds;
      }
    }
    this.waiting = this.waiting.filter(
      (w) => w.waitedS < PATIENCE_S && w.refusedS < REFUSED_PATIENCE_S,
    );
    if (!this.waiting.some((w) => w.group)) this.greetedS = 0;
    else if (guarded) this.greetedS += seconds;
    this.sinceAdmitS = this.greetedS < GREETING_S ? 0 : this.sinceAdmitS + seconds;
    while (this.waiting.length > 0) {
      const next = this.waiting[0];
      if (!next || !this.canEnter(next.roomId)) break;
      if (next.group && this.onDuty()) {
        if (!guarded || this.greetedS < GREETING_S || this.sinceAdmitS < ADMIT_EVERY_S) break;
        this.sinceAdmitS -= ADMIT_EVERY_S;
      }
      this.waiting.shift();
      this.enter(next.roomId, next.group);
    }
  }

  private touchSpot(exhibitId: string): Point | null {
    const exhibit = this.floor.exhibit(exhibitId);
    if (!exhibit) return null;
    const wall = centerOf(exhibit.at);
    const view = centerOf(exhibit.viewing);
    const gap = distance(wall, view) || 1;
    return {
      x: wall.x + ((view.x - wall.x) / gap) * TOUCH_REACH_M,
      y: wall.y + ((view.y - wall.y) / gap) * TOUCH_REACH_M,
    };
  }

  private startTouching(roomId: string): void {
    const choices = this.touchable.filter((id) => this.floor.exhibit(id)?.roomId === roomId);
    const untouched = choices.filter(
      (id) => !this.crowd.visitors.some((v) => v.touching?.exhibitId === id),
    );
    const pool = untouched.length > 0 ? untouched : choices;
    const exhibitId = pool[Math.floor(this.random() * pool.length)];
    const spot = exhibitId ? this.touchSpot(exhibitId) : null;
    if (!exhibitId || !spot) {
      this.touched.push(...choices.slice(0, 1));
      return;
    }
    const inRoom = this.crowd.visitors.filter(
      (v) => !v.leaving && !v.touching && this.floor.roomAt(v.position)?.id === roomId,
    );
    const visitor =
      inRoom.sort((a, b) => distance(a.position, spot) - distance(b.position, spot))[0] ??
      this.crowd.spawnTourist();
    this.crowd.goTouch(visitor, exhibitId, spot);
  }

  private watchTouchers(seconds: number): void {
    const usher = this.onDuty();
    const robots = (usher ? [usher] : [...this.robots.values()])
      .filter((robot) => robot.state() !== "moving")
      .map((robot) => robot.position());
    for (const visitor of this.crowd.visitors) {
      const touching = visitor.touching;
      if (!touching || visitor.path.length > 0) continue;
      if (!touching.reported) {
        touching.reported = true;
        this.touched.push(touching.exhibitId);
      }
      if (robots.some((robot) => distance(robot, visitor.position) <= STEP_BACK_WITHIN_M)) {
        const faced = (this.confronted.get(visitor.id) ?? 0) + seconds;
        this.confronted.set(visitor.id, faced);
        if (faced < STEP_BACK_AFTER_S) continue;
        this.confronted.delete(visitor.id);
        this.crowd.stepBack(visitor);
      }
    }
  }

  addFault(request: FaultRequest, nowMs: number): Fault | null {
    this.floor.room(request.roomId);
    if (request.kind === "touch") {
      this.startTouching(request.roomId);
      return null;
    }
    if (request.kind === "crowd") {
      for (let i = 0; i < CROWD_SIZE; i++) this.arrive(true);
      return null;
    }
    this.setAssist(request.roomId, request.kind === "sunlight" ? "blinds" : "climate", false);
    const existing = this.faults.find(
      (f) => f.kind === request.kind && f.roomId === request.roomId,
    );
    if (existing) return existing;
    const fault: Fault = { id: this.nextFaultId++, ...request, startedMs: nowMs };
    this.faults.push(fault);
    return fault;
  }

  removeFault(id: number): boolean {
    const fault = this.faults.find((f) => f.id === id);
    if (!fault) return false;
    this.faults = this.faults.filter((f) => f.id !== id);
    const stillFaulty = this.faults.some((f) => f.kind === fault.kind && f.roomId === fault.roomId);
    if (!stillFaulty && fault.kind === "hvac-failure")
      this.setAssist(fault.roomId, "climate", false);
    if (!stillFaulty && fault.kind === "sunlight") this.setAssist(fault.roomId, "blinds", false);
    return true;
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
          place: this.floor.placeAt(position),
          target: robot.target(),
          ...(robot.facing ? { heading: robot.facing() } : {}),
          ...(robot.waiting?.() ? { waiting: true } : {}),
          ...(robot.sensorCm ? { sensorCm: robot.sensorCm() } : {}),
        };
      }),
      visitors: this.crowd.visitors.map((v) => ({
        id: v.id,
        look: v.look,
        x: v.position.x,
        y: v.position.y,
        touching: v.touching !== null && v.path.length === 0,
      })),
      rooms: this.floor.venue.rooms.map((room) => ({
        id: room.id,
        ...this.reading(room.id),
        visitors: this.occupancy(room.id),
        queue: this.queueLength(room.id),
        assist: { ...(this.assists.get(room.id) ?? { climate: false, blinds: false }) },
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
