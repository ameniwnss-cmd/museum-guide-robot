import {
  type ChimePattern,
  DEFAULT_SPEED_MPS,
  type Expression,
  type LightMode,
  type RobotCommand,
  type RobotEvent,
  type RobotState,
  type RobotTelemetry,
} from "@museum/protocol";
import { centerOf, distance, type Floor, type Point, type Tile } from "@museum/venue";

export const WHEEL_DIAMETER_M = 0.1;
export const STEPS_PER_REVOLUTION = 200;
export const TILES_PER_STEP = (Math.PI * WHEEL_DIAMETER_M) / STEPS_PER_REVOLUTION;
export const SENSOR_RANGE_M = 2;
export const SLOW_WITHIN_M = 1.5;
export const STOP_WITHIN_M = 0.6;
export const SLOW_FACTOR = 0.4;
export const DETOUR_AFTER_S = 2.5;
export const REPORT_BLOCKED_AFTER_S = 12;
export const CLOSE_ENOUGH_M = 1.2;
export const CLOSE_ENOUGH_AFTER_S = 1;

export interface Surroundings {
  readonly ahead: number | null;
  readonly occupied: (tile: Tile) => boolean;
}
export const DOCK = "robot-bay";

export const DRAIN_MOVING_PER_MIN = 0.4;
export const DRAIN_IDLE_PER_MIN = 0.05;
export const CHARGE_PER_MIN = 3;
export const LOW_BATTERY_PCT = 20;
export const BATTERY_RECOVERED_PCT = 25;
export const MIN_BATTERY_TO_MOVE = 5;

export class RobotBody {
  position: Point;
  path: Point[] = [];
  target: string | null = null;
  travelled = 0;

  constructor(start: Point) {
    this.position = start;
  }

  get moving(): boolean {
    return this.path.length > 0;
  }

  route(floor: Floor, target: string, avoid?: (tile: Tile) => boolean): boolean {
    if (!floor.isPlace(target)) return false;
    const path = floor.findPath(this.position, floor.place(target), avoid);
    if (!path) return false;
    this.path = path;
    this.target = target;
    return true;
  }

  advance(budget: number): boolean {
    let remaining = budget;
    while (remaining > 0 && this.path.length > 0) {
      const next = this.path[0];
      if (!next) break;
      const gap = distance(this.position, next);
      if (gap <= remaining) {
        this.position = next;
        this.travelled += gap;
        remaining -= gap;
        this.path.shift();
      } else {
        this.position = {
          x: this.position.x + ((next.x - this.position.x) * remaining) / gap,
          y: this.position.y + ((next.y - this.position.y) * remaining) / gap,
        };
        this.travelled += remaining;
        remaining = 0;
      }
    }
    return this.path.length === 0;
  }
}

type EventBody = RobotEvent extends infer E
  ? E extends RobotEvent
    ? Omit<E, "ts">
    : never
  : never;

export type RobotOutput =
  | {
      kind: "ack";
      commandId: string;
      status: "accepted" | "done" | "rejected" | "failed";
      detail?: string;
    }
  | { kind: "event"; event: EventBody };

export class TwinRobot {
  readonly body: RobotBody;
  state: RobotState = "idle";
  batteryPct = 100;
  expression: Expression = "neutral";
  light: LightMode = "idle";
  lastChime: ChimePattern | null = null;
  speedMps = DEFAULT_SPEED_MPS;
  message = "";
  private readonly floor: Floor;
  private blockedS = 0;
  private nextDetourS = DETOUR_AFTER_S;
  private reportedBlock = false;
  private pendingMove: string | null = null;
  private lowBattery = false;
  private readonly speedFactor: number;

  constructor(floor: Floor, speedFactor = 1) {
    this.floor = floor;
    this.speedFactor = speedFactor;
    this.body = new RobotBody(centerOf(floor.venue.dock.at));
  }

  get place(): string | null {
    return this.floor.placeAt(this.body.position);
  }

  command(commandId: string, command: RobotCommand): RobotOutput[] {
    switch (command.action) {
      case "move-to":
        return this.startMove(commandId, command.target);
      case "dock":
        return this.startMove(commandId, this.floor.venue.dock.id);
      case "stop":
        if (this.state === "moving") this.state = "paused";
        return this.state === "paused"
          ? [ack(commandId, "done")]
          : [ack(commandId, "rejected", "not moving")];
      case "resume":
        if (this.state !== "paused") return [ack(commandId, "rejected", "not paused")];
        this.state = "moving";
        return [ack(commandId, "done")];
      case "set-expression":
        this.expression = command.expression;
        return [ack(commandId, "done")];
      case "set-light":
        this.light = command.mode;
        return [ack(commandId, "done")];
      case "chime":
        this.lastChime = command.pattern;
        return [ack(commandId, "done")];
      case "set-speed":
        this.speedMps = command.metresPerSecond;
        return [ack(commandId, "done")];
      case "show-message":
        this.message = command.text;
        return [ack(commandId, "done")];
    }
  }

  step(seconds: number, around: Surroundings | null = null): RobotOutput[] {
    const outputs: RobotOutput[] = [];
    const minutes = seconds / 60;

    if (this.state === "moving") {
      this.batteryPct -= DRAIN_MOVING_PER_MIN * minutes;
      const ahead = around?.ahead ?? null;
      const pace =
        ahead === null ? 1 : ahead < STOP_WITHIN_M ? 0 : ahead < SLOW_WITHIN_M ? SLOW_FACTOR : 1;
      if (pace === 0) outputs.push(...this.wait(seconds, ahead, around));
      else {
        this.clearWay();
        if (this.body.advance(this.speedMps * this.speedFactor * pace * seconds)) {
          outputs.push(...this.arrive());
        }
      }
    } else if (this.state === "charging") {
      this.batteryPct += CHARGE_PER_MIN * minutes;
    } else {
      this.batteryPct -= DRAIN_IDLE_PER_MIN * minutes;
    }
    this.batteryPct = Math.min(100, Math.max(0, this.batteryPct));

    if (!this.lowBattery && this.batteryPct < LOW_BATTERY_PCT) {
      this.lowBattery = true;
      outputs.push({
        kind: "event",
        event: { type: "low-battery", batteryPct: Math.round(this.batteryPct * 10) / 10 },
      });
    } else if (this.lowBattery && this.batteryPct > BATTERY_RECOVERED_PCT) {
      this.lowBattery = false;
    }
    return outputs;
  }

  telemetry(seq: number, ts: number, obstacleCm: number | null): RobotTelemetry {
    const steps = Math.round(this.body.travelled / TILES_PER_STEP);
    return {
      seq,
      ts,
      state: this.state,
      batteryPct: Math.round(this.batteryPct * 10) / 10,
      obstacleCm,
      roomId: this.place,
      odometry: { leftSteps: steps, rightSteps: steps },
      speedMps: this.speedMps,
      message: this.message,
    };
  }

  private wait(seconds: number, ahead: number | null, around: Surroundings | null): RobotOutput[] {
    this.blockedS += seconds;
    const outputs: RobotOutput[] = [];
    const target = this.body.target;
    if (
      target &&
      target !== this.floor.venue.dock.id &&
      this.blockedS >= CLOSE_ENOUGH_AFTER_S &&
      distance(this.body.position, this.floor.place(target)) <= CLOSE_ENOUGH_M
    ) {
      this.body.path = [];
      this.clearWay();
      return this.arrive();
    }
    if (around && target && this.blockedS >= this.nextDetourS) {
      this.nextDetourS = this.blockedS + DETOUR_AFTER_S;
      this.body.route(this.floor, target, around.occupied);
    }
    if (!this.reportedBlock && this.blockedS >= REPORT_BLOCKED_AFTER_S) {
      this.reportedBlock = true;
      outputs.push({
        kind: "event",
        event: { type: "obstacle-stop", distanceCm: Math.round((ahead ?? 0) * 100) },
      });
    }
    return outputs;
  }

  private clearWay(): void {
    this.blockedS = 0;
    this.nextDetourS = DETOUR_AFTER_S;
    this.reportedBlock = false;
  }

  private startMove(commandId: string, target: string): RobotOutput[] {
    if (this.batteryPct < MIN_BATTERY_TO_MOVE && target !== this.floor.venue.dock.id) {
      return [ack(commandId, "rejected", "battery too low")];
    }
    if (!this.floor.isPlace(target)) {
      return [ack(commandId, "rejected", "unknown destination")];
    }
    const outputs: RobotOutput[] = [];
    if (this.pendingMove)
      outputs.push(ack(this.pendingMove, "failed", "replaced by a newer command"));
    if (!this.body.route(this.floor, target)) {
      this.pendingMove = null;
      return [...outputs, ack(commandId, "rejected", "no route")];
    }
    this.pendingMove = commandId;
    this.state = "moving";
    outputs.push(ack(commandId, "accepted"));
    if (!this.body.moving) outputs.push(...this.arrive());
    return outputs;
  }

  private arrive(): RobotOutput[] {
    const target = this.body.target ?? "";
    const outputs: RobotOutput[] = [{ kind: "event", event: { type: "arrived", target } }];
    if (this.pendingMove) outputs.push(ack(this.pendingMove, "done"));
    this.pendingMove = null;
    this.state = target === this.floor.venue.dock.id ? "charging" : "guiding";
    this.expression = "happy";
    return outputs;
  }
}

function ack(
  commandId: string,
  status: "accepted" | "done" | "rejected" | "failed",
  detail?: string,
): RobotOutput {
  return detail === undefined
    ? { kind: "ack", commandId, status }
    : { kind: "ack", commandId, status, detail };
}
