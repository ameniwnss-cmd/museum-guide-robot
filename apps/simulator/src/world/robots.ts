import type {
  ChimePattern,
  Expression,
  LightMode,
  RobotCommand,
  RobotEvent,
  RobotState,
  RobotTelemetry,
} from "@museum/protocol";
import { centerOf, distance, type Floor, type Point } from "@museum/venue";

export const ROBOT_SPEED = 0.8;
export const TILES_PER_STEP = 0.01;
export const DOCK_ROOM = "robot-bay";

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

  route(floor: Floor, target: string): boolean {
    const destination = target === DOCK_ROOM ? centerOf(floor.venue.dock.at) : floor.center(target);
    const path = floor.findPath(this.position, destination);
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
  private readonly floor: Floor;
  private pendingMove: string | null = null;
  private lowBattery = false;

  constructor(floor: Floor) {
    this.floor = floor;
    this.body = new RobotBody(centerOf(floor.venue.dock.at));
  }

  get roomId(): string | null {
    return this.floor.roomAt(this.body.position)?.id ?? null;
  }

  command(commandId: string, command: RobotCommand): RobotOutput[] {
    switch (command.action) {
      case "move-to":
        return this.startMove(commandId, command.target);
      case "dock":
        return this.startMove(commandId, DOCK_ROOM);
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
    }
  }

  step(seconds: number): RobotOutput[] {
    const outputs: RobotOutput[] = [];
    const minutes = seconds / 60;

    if (this.state === "moving") {
      this.batteryPct -= DRAIN_MOVING_PER_MIN * minutes;
      if (this.body.advance(ROBOT_SPEED * seconds)) outputs.push(...this.arrive());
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
      roomId: this.roomId,
      odometry: { leftSteps: steps, rightSteps: steps },
    };
  }

  private startMove(commandId: string, target: string): RobotOutput[] {
    if (this.batteryPct < MIN_BATTERY_TO_MOVE && target !== DOCK_ROOM) {
      return [ack(commandId, "rejected", "battery too low")];
    }
    if (!this.floor.venue.rooms.some((room) => room.id === target)) {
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
    this.state = target === DOCK_ROOM ? "charging" : "guiding";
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
