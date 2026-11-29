import type { NodeCommand, RobotCommand } from "@museum/protocol";
import { nearestAhead } from "@museum/venue";
import { between, gaussian, type Random } from "../world/random.ts";
import { SENSOR_RANGE_M, type Surroundings, TwinRobot } from "../world/robots.ts";
import type { World } from "../world/world.ts";
import type { DeviceSink } from "./connection.ts";

export const NODE_INTERVAL_S = 5;
export const ROBOT_TELEMETRY_S = 1;
export const REPORT_GAP_S = 1;
export const LUX_STEP = 40;
export const MIN_ECHO_CM = 20;

const round = (value: number, digits: number) => Math.round(value * 10 ** digits) / 10 ** digits;

abstract class NodeTwin<K extends "artwork" | "room"> {
  protected seq = 0;
  protected intervalS = NODE_INTERVAL_S;
  protected sinceReportS: number;
  protected readonly sink: DeviceSink<K>;

  constructor(sink: DeviceSink<K>, random: Random) {
    this.sink = sink;
    this.sinceReportS = between(random, 0, NODE_INTERVAL_S);
  }

  tick(seconds: number, nowMs: number): void {
    this.sense(nowMs);
    this.sinceReportS += seconds;
    if (this.sinceReportS < this.intervalS && !this.urgent()) return;
    this.sinceReportS = 0;
    this.report(nowMs);
  }

  handle(commandId: string, command: NodeCommand, nowMs: number): void {
    switch (command.action) {
      case "set-interval":
        this.intervalS = command.seconds;
        this.sink.ack(commandId, "done");
        return;
      case "ping":
        this.sink.ack(commandId, "done");
        return;
      default:
        this.special(commandId, command, nowMs);
    }
  }

  protected urgent(): boolean {
    return false;
  }

  protected abstract sense(nowMs: number): void;
  protected abstract report(nowMs: number): void;
  protected abstract special(commandId: string, command: NodeCommand, nowMs: number): void;
}

export class ArtworkTwin extends NodeTwin<"artwork"> {
  private readonly world: World;
  private readonly roomId: string;
  private readonly exhibitId: string;
  private readonly random: Random;
  private alarm = false;
  private peakG = 0;
  private reportedLux: number | null = null;

  constructor(
    sink: DeviceSink<"artwork">,
    world: World,
    place: { roomId: string; exhibitId: string },
    random: Random,
  ) {
    super(sink, random);
    this.world = world;
    this.roomId = place.roomId;
    this.exhibitId = place.exhibitId;
    this.random = random;
  }

  protected sense(nowMs: number): void {
    if (this.world.takeTouches(this.exhibitId) === 0) return;
    const peakG = round(between(this.random, 0.6, 1.4), 2);
    this.peakG = Math.max(this.peakG, peakG);
    if (this.alarm) return;
    this.alarm = true;
    this.sink.publish("event", { type: "vibration-alarm", peakG, ts: nowMs });
  }

  protected override urgent(): boolean {
    const lux = this.world.reading(this.roomId).lux;
    return this.reportedLux !== null && Math.abs(lux - this.reportedLux) > LUX_STEP;
  }

  protected report(nowMs: number): void {
    const reading = this.world.reading(this.roomId);
    this.reportedLux = reading.lux;
    this.sink.publish("telemetry", {
      seq: this.seq++,
      ts: nowMs,
      temperatureC: round(reading.temperatureC + gaussian(this.random, 0.05), 1),
      humidityPct: round(
        Math.min(100, Math.max(0, reading.humidityPct + gaussian(this.random, 0.3))),
        1,
      ),
      lux: Math.max(0, Math.round(reading.lux + gaussian(this.random, 3))),
      vibrationG: round(Math.max(this.peakG, Math.abs(gaussian(this.random, 0.004))), 3),
    });
    this.peakG = 0;
  }

  protected special(commandId: string, command: NodeCommand, nowMs: number): void {
    if (command.action !== "silence-alarm") {
      this.sink.ack(commandId, "rejected", "unknown action");
      return;
    }
    this.alarm = false;
    this.sink.publish("event", { type: "alarm-silenced", ts: nowMs });
    this.sink.ack(commandId, "done");
  }
}

export class RoomTwin extends NodeTwin<"room"> {
  private readonly world: World;
  private readonly roomId: string;
  private readonly hasDoorSensor: boolean;
  private offset = { entries: 0, exits: 0 };
  private countsSince = 0;
  private motion = false;
  private readonly building: boolean;
  private reported: { state: string; door: string } | null = null;

  constructor(
    sink: DeviceSink<"room">,
    world: World,
    roomId: string,
    hasDoorSensor: boolean,
    random: Random,
    building = true,
  ) {
    super(sink, random);
    this.world = world;
    this.roomId = roomId;
    this.hasDoorSensor = hasDoorSensor;
    this.building = building;
  }

  protected override urgent(): boolean {
    if (!this.reported) return false;
    const now = this.signature();
    if (now.state !== this.reported.state) return true;
    return this.sinceReportS >= REPORT_GAP_S && now.door !== this.reported.door;
  }

  private signature(): { state: string; door: string } {
    const { waiting, group, hvacFault, assist } = this.world.building(this.roomId);
    const full = !this.world.hasSpace(this.roomId);
    return {
      state: JSON.stringify(
        this.building
          ? [this.world.countsSince, full, group > 0, hvacFault, assist]
          : [this.world.countsSince, full],
      ),
      door: JSON.stringify(this.building ? [waiting, group] : []),
    };
  }

  protected sense(): void {
    if (this.world.occupancy(this.roomId) > 0) this.motion = true;
  }

  protected report(nowMs: number): void {
    this.reported = this.signature();
    if (this.world.countsSince !== this.countsSince) {
      this.countsSince = this.world.countsSince;
      this.offset = { entries: 0, exits: 0 };
    }
    const counts = this.world.doorCounts(this.roomId);
    const entries = counts.entries - this.offset.entries;
    const exits = counts.exits - this.offset.exits;
    this.sink.publish("telemetry", {
      seq: this.seq++,
      ts: nowMs,
      visitors: Math.min(1000, this.world.occupancy(this.roomId)),
      entries,
      exits,
      motion: this.motion,
      doorOpen: this.hasDoorSensor ? false : null,
      ...(this.building ? this.world.building(this.roomId) : {}),
    });
    this.motion = false;
  }

  protected special(commandId: string, command: NodeCommand, nowMs: number): void {
    if (command.action === "set-assist") {
      this.world.setAssist(this.roomId, command.mode, command.on);
      this.sink.ack(commandId, "done");
      return;
    }
    if (command.action !== "reset-counter") {
      this.sink.ack(commandId, "rejected", "unknown action");
      return;
    }
    this.offset = this.world.doorCounts(this.roomId);
    this.sink.publish("event", { type: "counter-reset", ts: nowMs });
    this.sink.ack(commandId, "done");
  }
}

export class RobotTwin {
  readonly robot: TwinRobot;
  private readonly sink: DeviceSink<"robot">;
  private readonly world: World;
  private seq = 0;
  private sinceReportS = 0;

  constructor(sink: DeviceSink<"robot">, world: World, speedFactor = 1) {
    this.sink = sink;
    this.world = world;
    this.robot = new TwinRobot(world.floor, speedFactor);
  }

  handle(commandId: string, command: RobotCommand, nowMs: number): void {
    this.emit(this.robot.command(commandId, command), nowMs);
  }

  tick(seconds: number, nowMs: number): void {
    const around = this.surroundings();
    this.emit(this.robot.step(seconds, around), nowMs);
    this.sinceReportS += seconds;
    if (this.sinceReportS < ROBOT_TELEMETRY_S) return;
    this.sinceReportS = 0;
    const echo =
      around.ahead === null ? null : Math.max(MIN_ECHO_CM, Math.round(around.ahead * 100));
    this.sink.publish("telemetry", this.robot.telemetry(this.seq++, nowMs, echo));
  }

  private surroundings(): Surroundings {
    const body = this.robot.body;
    const people = this.world.crowd.visitors.map((visitor) => visitor.position);
    const next = body.path[0];
    const ahead = next ? nearestAhead(body.position, next, people, SENSOR_RANGE_M) : null;
    const taken = new Set(people.map((p) => `${Math.floor(p.x)},${Math.floor(p.y)}`));
    return { ahead, occupied: (tile) => taken.has(`${tile.x},${tile.y}`) };
  }

  private emit(outputs: ReturnType<TwinRobot["step"]>, nowMs: number): void {
    for (const output of outputs) {
      if (output.kind === "ack") this.sink.ack(output.commandId, output.status, output.detail);
      else this.sink.publish("event", { ...output.event, ts: nowMs } as never);
    }
  }
}
