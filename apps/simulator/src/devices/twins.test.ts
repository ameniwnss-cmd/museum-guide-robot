import { readFileSync } from "node:fs";
import type { DeviceKind } from "@museum/protocol";
import { decode } from "@museum/protocol";
import { Floor, museum } from "@museum/venue";
import { describe, expect, it } from "vitest";
import { seeded } from "../world/random.ts";
import { STEPS_PER_REVOLUTION, TILES_PER_STEP, WHEEL_DIAMETER_M } from "../world/robots.ts";
import { World } from "../world/world.ts";
import type { AckStatus, DeviceSink } from "./connection.ts";
import { ArtworkTwin, NODE_INTERVAL_S, RobotTwin, RoomTwin } from "./twins.ts";
import { WokwiRobot } from "./wokwiRobot.ts";

const floor = new Floor(museum);
const world = (start = 14 * 60) =>
  new World({
    floor,
    random: seeded(3),
    speed: 1,
    startClockMinutes: start,
    touchable: ["grande-jatte"],
  });

class RecordingSink<K extends DeviceKind> implements DeviceSink<K> {
  readonly sent: { channel: string; data: unknown }[] = [];
  readonly acks: { commandId: string; status: AckStatus; detail?: string }[] = [];
  private readonly kind: K;
  private readonly id: string;

  constructor(kind: K, id: string) {
    this.kind = kind;
    this.id = id;
  }

  publish(channel: string, data: unknown): void {
    const result = decode(`museum/${this.kind}/${this.id}/${channel}`, JSON.stringify(data));
    if (!result.ok) throw new Error(`${channel} failed its schema: ${result.detail}`);
    this.sent.push({ channel, data });
  }

  ack(commandId: string, status: AckStatus, detail?: string): void {
    this.acks.push(detail === undefined ? { commandId, status } : { commandId, status, detail });
  }

  of(channel: string) {
    return this.sent
      .filter((m) => m.channel === channel)
      .map((m) => m.data as Record<string, unknown>);
  }
}

const id = "7d0c4f9e-2f43-4a8b-9a51-3c1f0e6b2d11";
const GRANDE_JATTE = { roomId: "gallery", exhibitId: "grande-jatte" };

describe("artwork twin", () => {
  it("reports schema-valid readings at its interval and honours a new one", () => {
    const sink = new RecordingSink("artwork", "art-243");
    const twin = new ArtworkTwin(sink, world(), GRANDE_JATTE, seeded(1));
    for (let t = 0; t < 2 * NODE_INTERVAL_S; t++) twin.tick(1, 1_000 + t);
    expect(sink.of("telemetry").length).toBeGreaterThanOrEqual(1);
    twin.handle(id, { action: "set-interval", commandId: id, seconds: 1 }, 0);
    const before = sink.of("telemetry").length;
    for (let t = 0; t < 5; t++) twin.tick(1, 2_000 + t);
    expect(sink.of("telemetry").length - before).toBe(5);
  });

  it("raises a vibration alarm on touch and silences it on command", () => {
    const w = world();
    const sink = new RecordingSink("artwork", "art-243");
    const twin = new ArtworkTwin(sink, w, GRANDE_JATTE, seeded(1));
    w.addFault({ kind: "touch", roomId: "gallery" }, 0);
    twin.tick(1, 10);
    expect(sink.of("event")).toEqual([]);
    for (let t = 0; t < 120 && sink.of("event").length === 0; t++) {
      w.step(1);
      twin.tick(1, 20 + t);
    }
    expect(sink.of("event")).toMatchObject([{ type: "vibration-alarm" }]);
    twin.handle(id, { action: "silence-alarm", commandId: id }, 20);
    expect(sink.of("event").at(-1)).toMatchObject({ type: "alarm-silenced" });
    expect(sink.acks).toEqual([{ commandId: id, status: "done" }]);
  });
});

describe("room twin", () => {
  it("counts the visitors the world puts in its gallery", () => {
    const w = world();
    const sink = new RecordingSink("room", "rn-241");
    const twin = new RoomTwin(sink, w, "gallery", false, seeded(1));
    w.addFault({ kind: "crowd", roomId: "gallery" }, 0);
    for (let t = 0; t < 90; t++) {
      w.step(1);
      twin.tick(1, t);
    }
    const last = sink.of("telemetry").at(-1);
    expect(last).toMatchObject({ doorOpen: null, motion: true });
    expect(last?.visitors).toBe(w.occupancy("gallery"));
    expect(Number(last?.entries) - Number(last?.exits)).toBe(w.occupancy("gallery"));
  });

  it("switches the room's climate unit and blinds on command", () => {
    const w = world();
    const sink = new RecordingSink("room", "rn-1");
    const twin = new RoomTwin(sink, w, "gallery", false, seeded(1));
    twin.handle(id, { action: "set-assist", commandId: id, mode: "blinds", on: true }, 0);
    expect(sink.acks).toEqual([{ commandId: id, status: "done" }]);
    expect(w.snapshot(0).rooms[0]?.assist).toEqual({ climate: false, blinds: true });
  });

  it("reports a failed air conditioning on the next tick instead of the next interval", () => {
    const w = world();
    const sink = new RecordingSink("room", "rn-1");
    const twin = new RoomTwin(sink, w, "gallery", false, seeded(1));
    for (let t = 0; t < 6; t++) twin.tick(1, t);
    const before = sink.of("telemetry").length;
    w.addFault({ kind: "hvac-failure", roomId: "gallery" }, 0);
    twin.tick(0.25, 10);
    expect(sink.of("telemetry")).toHaveLength(before + 1);
    expect(sink.of("telemetry").at(-1)).toMatchObject({ hvacFault: true });
  });

  it("rejects actions it does not support", () => {
    const sink = new RecordingSink("room", "rn-241");
    new RoomTwin(sink, world(), "gallery", false, seeded(1)).handle(
      id,
      { action: "silence-alarm", commandId: id },
      0,
    );
    expect(sink.acks).toEqual([{ commandId: id, status: "rejected", detail: "unknown action" }]);
  });
});

describe("robot twin", () => {
  it("publishes acks, an arrival event and telemetry that all pass the schemas", () => {
    const sink = new RecordingSink("robot", "guide-2");
    const twin = new RobotTwin(sink, world());
    twin.handle(id, { action: "move-to", commandId: id, target: "the-bedroom" }, 0);
    for (let t = 0; t < 120; t += 0.25) twin.tick(0.25, t * 1000);
    expect(sink.acks.map((a) => a.status)).toEqual(["accepted", "done"]);
    expect(sink.of("event")).toMatchObject([{ type: "arrived", target: "the-bedroom" }]);
    expect(sink.of("telemetry").at(-1)).toMatchObject({ state: "guiding", roomId: "the-bedroom" });
  });
});

describe("Wokwi robot tracking", () => {
  const stepsFor = (metres: number) => Math.round(metres / TILES_PER_STEP);
  const telemetry = (state: "moving" | "idle", steps: number) => ({
    seq: 0,
    ts: 0,
    state,
    batteryPct: 80,
    obstacleCm: null,
    roomId: null,
    odometry: { leftSteps: steps, rightSteps: steps },
  });

  it("moves along the route only as far as the real wheels turned", () => {
    const robot = new WokwiRobot("guide-1", floor);
    robot.observeCommand({ action: "move-to", commandId: id, target: "paris-street" });
    robot.observeTelemetry(telemetry("moving", 1000));
    const start = robot.position();
    robot.observeTelemetry(telemetry("moving", 1000 + stepsFor(3)));
    for (let t = 0; t < 40; t++) robot.glide(0.1);
    const moved = Math.hypot(robot.position().x - start.x, robot.position().y - start.y);
    expect(moved).toBeCloseTo(3, 0);
    expect(robot.target()).toBe("paris-street");
  });

  it("glides between reports instead of jumping, and counts as moving meanwhile", () => {
    const robot = new WokwiRobot("guide-1", floor);
    robot.observeCommand({ action: "move-to", commandId: id, target: "paris-street" });
    robot.observeTelemetry(telemetry("moving", 0));
    const start = robot.position();
    robot.observeTelemetry(telemetry("moving", 200));
    expect(robot.position()).toEqual(start);
    robot.glide(0.5);
    const early = Math.hypot(robot.position().x - start.x, robot.position().y - start.y);
    expect(early).toBeGreaterThan(0);
    expect(early).toBeLessThan(1.9);
    expect(robot.state()).toBe("moving");
  });

  it("can make up for a slow simulator by covering more ground per wheel step", () => {
    const travelled = (scale: number) => {
      const robot = new WokwiRobot("guide-1", floor, scale);
      robot.observeCommand({ action: "move-to", commandId: id, target: "paris-street" });
      robot.observeTelemetry(telemetry("moving", 0));
      robot.observeTelemetry(telemetry("moving", 200));
      for (let t = 0; t < 40; t++) robot.glide(0.1);
      return robot.body.travelled;
    };
    expect(travelled(2.5)).toBeCloseTo(travelled(1) * 2.5, 1);
  });

  it("ignores a counter reset after a reboot", () => {
    const robot = new WokwiRobot("guide-1", floor);
    robot.observeCommand({ action: "move-to", commandId: id, target: "paris-street" });
    robot.observeTelemetry(telemetry("moving", 4000));
    const before = robot.position();
    robot.observeTelemetry(telemetry("moving", 0));
    expect(robot.position()).toEqual(before);
  });

  it("hears its target loudest once it gets there", () => {
    const robot = new WokwiRobot("guide-1", floor);
    robot.observeCommand({ action: "move-to", commandId: id, target: "water-lilies" });
    robot.observeTelemetry(telemetry("moving", 0));
    robot.observeTelemetry(telemetry("moving", stepsFor(30)));
    for (let t = 0; t < 200; t++) robot.glide(0.1);
    const loudest = Object.entries(robot.beacons()).sort((a, b) => b[1] - a[1])[0];
    expect(loudest?.[0]).toBe("water-lilies");
    expect(loudest?.[1]).toBeGreaterThanOrEqual(-60);
  });
});

describe("robot wheels", () => {
  const firmware = readFileSync(
    new URL("../../../../firmware/boards/robot-body/main.cpp", import.meta.url),
    "utf8",
  );
  const constant = (name: string) => Number(firmware.match(new RegExp(`${name} = ([0-9.]+)`))?.[1]);

  it("are the same size in the firmware and in the simulator", () => {
    expect(constant("kWheelDiameterM")).toBe(WHEEL_DIAMETER_M);
    expect(constant("kStepsPerRevolution")).toBe(STEPS_PER_REVOLUTION);
  });
});
