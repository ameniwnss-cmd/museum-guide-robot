import type { DeviceView } from "@museum/api-contract";
import { decode } from "@museum/protocol";
import { museum } from "@museum/venue";
import { describe, expect, it } from "vitest";
import { type Desired, evaluate, eventCondition } from "./rules.ts";

const room = (id: string) => museum.rooms.find((r) => r.id === id);
const never = () => false;
const always = () => true;

const artwork = (readings: Partial<Record<string, number>>, alarm = false): DeviceView => ({
  kind: "artwork",
  id: "art-1",
  runtime: "wokwi",
  connectivity: "online",
  firmware: null,
  lastSeenMs: 0,
  received: 1,
  roomId: "gallery",
  alarm,
  risk: null,
  telemetry: {
    seq: 1,
    ts: 1,
    temperatureC: 21,
    humidityPct: 50,
    lux: 150,
    vibrationG: 0,
    ...readings,
  },
});

const robot = (state: string, batteryPct: number): DeviceView => ({
  kind: "robot",
  id: "guide-1",
  runtime: "wokwi",
  connectivity: "online",
  firmware: null,
  lastSeenMs: 0,
  received: 1,
  place: "water-lilies",
  telemetry: {
    seq: 1,
    ts: 1,
    state: state as never,
    batteryPct,
    obstacleCm: null,
    roomId: "gallery",
    odometry: { leftSteps: 0, rightSteps: 0 },
  },
});

const active = (desired: Desired[]) =>
  desired.flatMap((d) => (d.condition ? [`${d.condition.kind}:${d.condition.severity}`] : []));

describe("artwork climate", () => {
  it("raises nothing when the painting is in its safe range", () => {
    expect(active(evaluate(artwork({}), room("gallery"), never))).toEqual([]);
  });

  it("grades humidity as a warning, then critical as it drifts further", () => {
    expect(active(evaluate(artwork({ humidityPct: 62 }), room("gallery"), never))).toEqual([
      "humidity:warning",
    ]);
    expect(active(evaluate(artwork({ humidityPct: 70 }), room("gallery"), never))).toEqual([
      "humidity:critical",
    ]);
  });

  it("keeps an active alert until the reading is safely back inside the range", () => {
    const nearEdge = artwork({ humidityPct: 59 });
    expect(active(evaluate(nearEdge, room("gallery"), never))).toEqual([]);
    expect(active(evaluate(nearEdge, room("gallery"), always))).toEqual(["humidity:warning"]);
    expect(active(evaluate(artwork({ humidityPct: 55 }), room("gallery"), always))).toEqual([]);
  });

  it("does not hold a light alert open when the gallery goes dark", () => {
    expect(active(evaluate(artwork({ lux: 5 }), room("gallery"), always))).toEqual([]);
  });

  it("flags too much light and an active vibration alarm", () => {
    const desired = evaluate(artwork({ lux: 500 }, true), room("gallery"), never);
    expect(active(desired)).toEqual(["light:warning", "vibration:critical"]);
    expect(desired.find((d) => d.condition?.kind === "light")?.condition?.message).toBe(
      "Impressionist Highlights: light 500 lux, safe range up to 300 lux",
    );
  });
});

describe("air conditioning", () => {
  const node = (hvacFault: boolean, climate: boolean): DeviceView => ({
    kind: "room",
    id: "rn-1",
    runtime: "twin",
    connectivity: "online",
    firmware: null,
    lastSeenMs: 0,
    received: 1,
    roomId: "gallery",
    telemetry: {
      seq: 1,
      ts: 1,
      visitors: 3,
      entries: 3,
      exits: 0,
      motion: true,
      doorOpen: null,
      hvacFault,
      assist: { climate, blinds: false },
    },
  });

  it("raises a critical alert at once and calms down when the climate unit runs", () => {
    expect(active(evaluate(node(true, false), room("gallery"), never))).toEqual([
      "hvac-failure:critical",
    ]);
    expect(active(evaluate(node(true, true), room("gallery"), never))).toEqual([
      "hvac-failure:info",
    ]);
    expect(active(evaluate(node(false, false), room("gallery"), never))).toEqual([]);
  });
});

describe("the real door counter", () => {
  const door = (visitors: number, runtime: "twin" | "wokwi"): DeviceView => ({
    kind: "room",
    id: "rn-2",
    runtime,
    connectivity: "online",
    firmware: null,
    lastSeenMs: 0,
    received: 1,
    roomId: "gallery",
    telemetry: {
      seq: 1,
      ts: 1,
      visitors,
      entries: visitors,
      exits: 0,
      motion: true,
      doorOpen: null,
    },
  });

  it("uses the small demo capacity for the Wokwi board only", () => {
    expect(active(evaluate(door(4, "wokwi"), room("gallery"), never))).toEqual([
      "room-crowded:warning",
    ]);
    expect(active(evaluate(door(4, "twin"), room("gallery"), never))).toEqual([]);
  });
});

describe("robot safety", () => {
  it("raises a critical alert while the emergency stop is engaged", () => {
    expect(active(evaluate(robot("emergency-stop", 80), undefined, never))).toEqual([
      "emergency-stop:critical",
    ]);
  });

  it("warns on low battery and waits for 25% before clearing", () => {
    expect(active(evaluate(robot("idle", 19), undefined, never))).toEqual(["low-battery:warning"]);
    expect(active(evaluate(robot("idle", 22), undefined, always))).toEqual(["low-battery:warning"]);
    expect(active(evaluate(robot("idle", 26), undefined, always))).toEqual([]);
  });
});

describe("rooms and connectivity", () => {
  const roomNode = (visitors: number): DeviceView => ({
    kind: "room",
    id: "rn-1",
    runtime: "twin",
    connectivity: "online",
    firmware: null,
    lastSeenMs: 0,
    received: 1,
    roomId: "gallery",
    telemetry: {
      seq: 1,
      ts: 1,
      visitors,
      entries: visitors,
      exits: 0,
      motion: true,
      doorOpen: null,
    },
  });

  it("warns when a gallery is over capacity and clears below 90%", () => {
    expect(active(evaluate(roomNode(31), room("gallery"), never))).toEqual([
      "room-crowded:warning",
    ]);
    expect(active(evaluate(roomNode(28), room("gallery"), always))).toEqual([
      "room-crowded:warning",
    ]);
    expect(active(evaluate(roomNode(27), room("gallery"), always))).toEqual([]);
  });

  it("warns about a device that went offline but not one never seen", () => {
    const offline = { ...artwork({}), connectivity: "offline" as const };
    const unseen = { ...artwork({}), connectivity: "never-seen" as const, telemetry: null };
    expect(active(evaluate(offline, room("gallery"), never))).toEqual(["device-offline:warning"]);
    expect(active(evaluate(unseen, room("gallery"), never))).toEqual([]);
  });
});

describe("one-shot robot events", () => {
  const event = (data: object) => {
    const result = decode("museum/robot/guide-1/event", JSON.stringify(data));
    if (!result.ok) throw new Error(result.error);
    return result.envelope;
  };

  it("turns a bump into a warning and an obstacle stop into information", () => {
    expect(eventCondition(event({ type: "bump", peakG: 2.4, ts: 1 }), null)).toMatchObject({
      kind: "bump",
      severity: "warning",
    });
    expect(
      eventCondition(event({ type: "obstacle-stop", distanceCm: 22, ts: 1 }), null),
    ).toMatchObject({ kind: "obstacle", severity: "info" });
  });

  it("ignores events that are covered by state", () => {
    expect(eventCondition(event({ type: "emergency-stop", engaged: true, ts: 1 }), null)).toBe(
      null,
    );
  });
});
