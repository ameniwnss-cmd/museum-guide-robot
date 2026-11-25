import { collection } from "@museum/collection";
import type { DeviceKind } from "@museum/protocol";
import { decode } from "@museum/protocol";
import { Floor, museum } from "@museum/venue";
import { describe, expect, it } from "vitest";
import { seeded } from "../world/random.ts";
import { World } from "../world/world.ts";
import type { AckStatus, DeviceSink } from "./connection.ts";
import { ArtworkTwin, NODE_INTERVAL_S, RobotTwin, RoomTwin } from "./twins.ts";
import { WokwiRobot } from "./wokwiRobot.ts";

const floor = new Floor(museum);
const paintings = new Map<string, number>();
for (const a of collection.artworks) paintings.set(a.roomId, (paintings.get(a.roomId) ?? 0) + 1);
const world = (start = 14 * 60) =>
  new World({ floor, paintings, random: seeded(3), speed: 1, startClockMinutes: start });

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

describe("artwork twin", () => {
  it("reports schema-valid readings at its interval and honours a new one", () => {
    const sink = new RecordingSink("artwork", "art-243");
    const twin = new ArtworkTwin(sink, world(), "gallery-243", seeded(1));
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
    const twin = new ArtworkTwin(sink, w, "gallery-243", seeded(1));
    w.addFault({ kind: "touch", roomId: "gallery-243" }, 0);
    twin.tick(1, 10);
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
    const twin = new RoomTwin(sink, w, "gallery-241", false, seeded(1));
    w.addFault({ kind: "crowd", roomId: "gallery-241" }, 0);
    for (let t = 0; t < 90; t++) {
      w.step(1);
      twin.tick(1, t);
    }
    const last = sink.of("telemetry").at(-1);
    expect(last).toMatchObject({ doorOpen: null, motion: true });
    expect(last?.visitors).toBe(w.occupancy("gallery-241"));
    expect(Number(last?.entries) - Number(last?.exits)).toBe(w.occupancy("gallery-241"));
  });

  it("rejects actions it does not support", () => {
    const sink = new RecordingSink("room", "rn-241");
    new RoomTwin(sink, world(), "gallery-241", false, seeded(1)).handle(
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
    twin.handle(id, { action: "move-to", commandId: id, target: "gallery-241" }, 0);
    for (let t = 0; t < 120; t += 0.25) twin.tick(0.25, t * 1000);
    expect(sink.acks.map((a) => a.status)).toEqual(["accepted", "done"]);
    expect(sink.of("event")).toMatchObject([{ type: "arrived", target: "gallery-241" }]);
    expect(sink.of("telemetry").at(-1)).toMatchObject({ state: "guiding", roomId: "gallery-241" });
  });
});

describe("Wokwi robot tracking", () => {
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
    robot.observeCommand({ action: "move-to", commandId: id, target: "gallery-243" });
    robot.observeTelemetry(telemetry("moving", 1000));
    const start = robot.position();
    robot.observeTelemetry(telemetry("moving", 1300));
    const moved = Math.hypot(robot.position().x - start.x, robot.position().y - start.y);
    expect(moved).toBeCloseTo(3, 0);
    expect(robot.target()).toBe("gallery-243");
  });

  it("ignores a counter reset after a reboot", () => {
    const robot = new WokwiRobot("guide-1", floor);
    robot.observeCommand({ action: "move-to", commandId: id, target: "gallery-243" });
    robot.observeTelemetry(telemetry("moving", 4000));
    const before = robot.position();
    robot.observeTelemetry(telemetry("moving", 0));
    expect(robot.position()).toEqual(before);
  });

  it("hears its target loudest once it gets there", () => {
    const robot = new WokwiRobot("guide-1", floor);
    robot.observeCommand({ action: "move-to", commandId: id, target: "gallery-201" });
    robot.observeTelemetry(telemetry("moving", 0));
    robot.observeTelemetry(telemetry("moving", 4000));
    const loudest = Object.entries(robot.beacons()).sort((a, b) => b[1] - a[1])[0];
    expect(loudest?.[0]).toBe("gallery-201");
    expect(loudest?.[1]).toBeGreaterThanOrEqual(-60);
  });
});
