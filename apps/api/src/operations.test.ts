import type { LiveMessage } from "@museum/api-contract";
import { museum } from "@museum/venue";
import { beforeEach, describe, expect, it } from "vitest";
import { ACK_TIMEOUT_MS, InvalidCommandError } from "./commands/book.ts";
import { Operations, UnknownDeviceError } from "./operations.ts";
import { STALE_AFTER_MS } from "./state/registry.ts";
import { MemoryStore } from "./testing/memoryStore.ts";

const T0 = 1_764_000_000_000;

const artworkReading = (humidityPct: number, seq = 1) =>
  JSON.stringify({ seq, ts: T0, temperatureC: 21, humidityPct, lux: 150, vibrationG: 0 });

let store: MemoryStore;
let published: { topic: string; payload: string }[];
let broadcasts: LiveMessage[];
let operations: Operations;

beforeEach(async () => {
  store = new MemoryStore();
  published = [];
  broadcasts = [];
  operations = new Operations({
    venue: museum,
    store,
    publish: async (topic, payload) => {
      published.push({ topic, payload });
    },
    broadcast: (message) => broadcasts.push(message),
    logger: { info: () => {}, warn: () => {} },
  });
  await operations.start();
});

const send = (topic: string, payload: string, at = T0, retained = false) =>
  operations.handleMessage(topic, payload, retained, at);

const openAlertKinds = () =>
  store.alerts.filter((a) => a.resolvedMs === null).map((a) => `${a.kind}:${a.severity}`);

describe("ingesting device messages", () => {
  it("stores telemetry, marks the device online and broadcasts it", async () => {
    await send("museum/artwork/art-1/telemetry", artworkReading(50));
    expect(store.telemetry).toHaveLength(1);
    expect(operations.registry.view("art-1")).toMatchObject({
      connectivity: "online",
      lastSeenMs: T0,
      received: 1,
    });
    expect(broadcasts.map((m) => m.type)).toEqual(["device"]);
  });

  it("stamps a reading with its arrival time when the board's clock has fallen behind", async () => {
    await send("museum/artwork/art-1/telemetry", artworkReading(50), T0 + 600_000);
    expect(store.telemetry[0]?.data).toMatchObject({ ts: T0 + 600_000 });
    await send("museum/artwork/art-1/telemetry", artworkReading(50, 2), T0 + 2000);
    expect(store.telemetry[1]?.data).toMatchObject({ ts: T0 });
  });

  it("raises, escalates and resolves a humidity alert as readings change", async () => {
    await send("museum/artwork/art-1/telemetry", artworkReading(62));
    expect(openAlertKinds()).toEqual(["humidity:warning"]);

    await send("museum/artwork/art-1/telemetry", artworkReading(68, 2));
    expect(openAlertKinds()).toEqual(["humidity:critical"]);

    await send("museum/artwork/art-1/telemetry", artworkReading(66, 3));
    expect(store.alerts).toHaveLength(2);

    await send("museum/artwork/art-1/telemetry", artworkReading(50, 4));
    expect(openAlertKinds()).toEqual([]);
    expect(store.alerts.every((a) => a.resolvedMs !== null)).toBe(true);
  });

  it("tracks the vibration alarm from raise to silence", async () => {
    await send(
      "museum/artwork/art-1/event",
      JSON.stringify({ type: "vibration-alarm", peakG: 0.9, ts: T0 }),
    );
    expect(openAlertKinds()).toEqual(["vibration:critical"]);
    await send("museum/artwork/art-1/event", JSON.stringify({ type: "alarm-silenced", ts: T0 }));
    expect(openAlertKinds()).toEqual([]);
    expect(store.events).toHaveLength(2);
  });

  it("records a one-shot alert for a bump", async () => {
    await send("museum/robot/guide-1/event", JSON.stringify({ type: "bump", peakG: 2, ts: T0 }));
    expect(store.alerts).toMatchObject([{ kind: "bump", resolvedMs: T0 }]);
  });

  it("rejects invalid payloads and devices that are not in the museum", async () => {
    await send("museum/artwork/art-1/telemetry", "{not json");
    await send("museum/artwork/art-999/telemetry", artworkReading(50));
    await send("museum/robot/art-1/status", JSON.stringify({ online: true }));
    expect(operations.rejectedMessages).toBe(3);
    expect(store.telemetry).toHaveLength(0);
  });

  it("takes a retained last will as offline without a last-seen time", async () => {
    await send("museum/robot/guide-1/status", JSON.stringify({ online: false }), T0, true);
    expect(operations.registry.view("guide-1")).toMatchObject({
      connectivity: "offline",
      lastSeenMs: null,
    });
    expect(openAlertKinds()).toEqual(["device-offline:warning"]);
  });

  it("marks a silent device offline after the stale window, then back online", async () => {
    await send(
      "museum/room/rn-2/telemetry",
      JSON.stringify({
        seq: 1,
        ts: T0,
        visitors: 3,
        entries: 3,
        exits: 0,
        motion: true,
        doorOpen: false,
      }),
    );
    await operations.sweep(T0 + STALE_AFTER_MS);
    expect(operations.registry.view("rn-2")?.connectivity).toBe("online");

    await operations.sweep(T0 + STALE_AFTER_MS + 1);
    expect(operations.registry.view("rn-2")?.connectivity).toBe("offline");
    expect(openAlertKinds()).toEqual(["device-offline:warning"]);

    await send("museum/room/rn-2/status", JSON.stringify({ online: true }), T0 + 60_000);
    expect(openAlertKinds()).toEqual([]);
  });

  it("ignores its own commands and simulator beacons", async () => {
    await send(
      "museum/robot/guide-1/beacons",
      JSON.stringify({ ts: T0, rssi: { "water-lilies": -50 } }),
    );
    expect(operations.registry.view("guide-1")?.connectivity).toBe("never-seen");
  });
});

describe("commands", () => {
  const ack = (commandId: string, status: string) => JSON.stringify({ commandId, status, ts: T0 });

  it("publishes a valid command and follows its acks to completion", async () => {
    const record = await operations.issueCommand(
      "guide-1",
      { action: "move-to", target: "paris-street" },
      T0,
    );
    expect(record).toMatchObject({
      status: "sent",
      action: "move-to",
      payload: { target: "paris-street" },
    });
    expect(published).toHaveLength(1);
    expect(published[0]?.topic).toBe("museum/robot/guide-1/cmd");
    expect(JSON.parse(published[0]?.payload ?? "{}")).toMatchObject({
      commandId: record.commandId,
    });

    await send("museum/robot/guide-1/ack", ack(record.commandId, "accepted"));
    await send("museum/robot/guide-1/ack", ack(record.commandId, "done"));
    expect(store.commands.get(record.commandId)?.status).toBe("done");
    expect(broadcasts.flatMap((m) => (m.type === "command" ? [m.command.status] : []))).toEqual([
      "sent",
      "accepted",
      "done",
    ]);
  });

  it("refuses an action the device does not support", async () => {
    await expect(
      operations.issueCommand("rn-2", { action: "move-to", target: "paris-street" }, T0),
    ).rejects.toBeInstanceOf(InvalidCommandError);
    expect(published).toHaveLength(0);
  });

  it("refuses an unknown device", async () => {
    await expect(operations.issueCommand("guide-9", { action: "dock" }, T0)).rejects.toBeInstanceOf(
      UnknownDeviceError,
    );
  });

  it("times out a command the device never acknowledges", async () => {
    const record = await operations.issueCommand("art-1", { action: "ping" }, T0);
    await operations.sweep(T0 + ACK_TIMEOUT_MS + 1);
    expect(store.commands.get(record.commandId)).toMatchObject({ status: "timeout" });
  });

  it("ignores an ack that claims to come from another device", async () => {
    const record = await operations.issueCommand("guide-1", { action: "dock" }, T0);
    await send("museum/robot/guide-2/ack", ack(record.commandId, "done"));
    expect(store.commands.get(record.commandId)?.status).toBe("sent");
  });
});
