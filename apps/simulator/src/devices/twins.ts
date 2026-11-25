import type { NodeCommand, RobotCommand } from "@museum/protocol";
import { distance } from "@museum/venue";
import { between, gaussian, type Random } from "../world/random.ts";
import { TwinRobot } from "../world/robots.ts";
import type { World } from "../world/world.ts";
import type { DeviceSink } from "./connection.ts";

export const NODE_INTERVAL_S = 5;
export const ROBOT_TELEMETRY_S = 1;
export const SENSOR_RANGE_TILES = 4;
export const MIN_ECHO_CM = 20;

const round = (value: number, digits: number) => Math.round(value * 10 ** digits) / 10 ** digits;

abstract class NodeTwin<K extends "artwork" | "room"> {
  protected seq = 0;
  protected intervalS = NODE_INTERVAL_S;
  private sinceReportS: number;
  protected readonly sink: DeviceSink<K>;

  constructor(sink: DeviceSink<K>, random: Random) {
    this.sink = sink;
    this.sinceReportS = between(random, 0, NODE_INTERVAL_S);
  }

  tick(seconds: number, nowMs: number): void {
    this.sense(nowMs);
    this.sinceReportS += seconds;
    if (this.sinceReportS < this.intervalS) return;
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

  protected abstract sense(nowMs: number): void;
  protected abstract report(nowMs: number): void;
  protected abstract special(commandId: string, command: NodeCommand, nowMs: number): void;
}

export class ArtworkTwin extends NodeTwin<"artwork"> {
  private readonly world: World;
  private readonly roomId: string;
  private readonly random: Random;
  private alarm = false;
  private peakG = 0;

  constructor(sink: DeviceSink<"artwork">, world: World, roomId: string, random: Random) {
    super(sink, random);
    this.world = world;
    this.roomId = roomId;
    this.random = random;
  }

  protected sense(nowMs: number): void {
    if (this.world.takeTouches(this.roomId) === 0) return;
    const peakG = round(between(this.random, 0.6, 1.4), 2);
    this.peakG = Math.max(this.peakG, peakG);
    if (this.alarm) return;
    this.alarm = true;
    this.sink.publish("event", { type: "vibration-alarm", peakG, ts: nowMs });
  }

  protected report(nowMs: number): void {
    const reading = this.world.reading(this.roomId);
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
    if (!this.alarm) {
      this.sink.ack(commandId, "rejected", "no active alarm");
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
  private motion = false;

  constructor(
    sink: DeviceSink<"room">,
    world: World,
    roomId: string,
    hasDoorSensor: boolean,
    random: Random,
  ) {
    super(sink, random);
    this.world = world;
    this.roomId = roomId;
    this.hasDoorSensor = hasDoorSensor;
  }

  protected sense(): void {
    if (this.world.occupancy(this.roomId) > 0) this.motion = true;
  }

  protected report(nowMs: number): void {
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
    });
    this.motion = false;
  }

  protected special(commandId: string, command: NodeCommand, nowMs: number): void {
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

  constructor(sink: DeviceSink<"robot">, world: World) {
    this.sink = sink;
    this.world = world;
    this.robot = new TwinRobot(world.floor);
  }

  handle(commandId: string, command: RobotCommand, nowMs: number): void {
    this.emit(this.robot.command(commandId, command), nowMs);
  }

  tick(seconds: number, nowMs: number): void {
    this.emit(this.robot.step(seconds), nowMs);
    this.sinceReportS += seconds;
    if (this.sinceReportS < ROBOT_TELEMETRY_S) return;
    this.sinceReportS = 0;
    this.sink.publish(
      "telemetry",
      this.robot.telemetry(this.seq++, nowMs, this.nearestVisitorCm()),
    );
  }

  private nearestVisitorCm(): number | null {
    const here = this.robot.body.position;
    let nearest = Number.POSITIVE_INFINITY;
    for (const visitor of this.world.crowd.visitors) {
      nearest = Math.min(nearest, distance(here, visitor.position));
    }
    if (nearest > SENSOR_RANGE_TILES) return null;
    return Math.max(MIN_ECHO_CM, Math.round(nearest * 100));
  }

  private emit(outputs: ReturnType<TwinRobot["step"]>, nowMs: number): void {
    for (const output of outputs) {
      if (output.kind === "ack") this.sink.ack(output.commandId, output.status, output.detail);
      else this.sink.publish("event", { ...output.event, ts: nowMs } as never);
    }
  }
}
