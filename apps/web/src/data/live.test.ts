import type { Alert, CommandRecord, DeviceView } from "@museum/api-contract";
import { describe, expect, it } from "vitest";
import {
  initialLiveState,
  MAX_COMMANDS,
  MAX_SPEECH,
  openAlerts,
  recentCommands,
  reduceLive,
} from "./live.ts";

const device: DeviceView = {
  kind: "room",
  id: "rn-1",
  runtime: "wokwi",
  connectivity: "online",
  firmware: null,
  lastSeenMs: 1,
  received: 1,
  roomId: "gallery",
  telemetry: null,
};

const alert = (
  id: number,
  severity: Alert["severity"],
  raisedMs: number,
  resolved = false,
): Alert => ({
  id,
  kind: "humidity",
  severity,
  deviceId: "art-1",
  roomId: "gallery",
  message: "m",
  raisedMs,
  resolvedMs: resolved ? raisedMs + 1 : null,
  acknowledgedMs: null,
});

const command = (n: number): CommandRecord => ({
  commandId: `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`,
  deviceId: "guide-1",
  action: "ping",
  payload: {},
  status: "sent",
  detail: null,
  issuedMs: n,
  updatedMs: n,
});

describe("reduceLive", () => {
  it("loads a snapshot and becomes ready", () => {
    const state = reduceLive(initialLiveState, {
      type: "snapshot",
      devices: [device],
      alerts: [alert(2, "warning", 20), alert(1, "critical", 10)],
      commands: [],
      tours: [],
    });
    expect(state.ready).toBe(true);
    expect(state.devices.get("rn-1")).toEqual(device);
    expect(state.alerts.size).toBe(2);
  });

  it("replaces a device and an alert when they change", () => {
    let state = reduceLive(initialLiveState, { type: "alert", alert: alert(1, "warning", 10) });
    state = reduceLive(state, { type: "alert", alert: alert(1, "warning", 10, true) });
    state = reduceLive(state, { type: "device", device: { ...device, received: 9 } });
    expect(state.alerts.get(1)?.resolvedMs).toBe(11);
    expect(state.devices.get("rn-1")?.received).toBe(9);
  });

  it("keeps only the most recent commands", () => {
    let state = initialLiveState;
    for (let n = 1; n <= MAX_COMMANDS + 5; n++) {
      state = reduceLive(state, { type: "command", command: command(n) });
    }
    expect(state.commands.size).toBe(MAX_COMMANDS);
    expect(recentCommands(state, 1)[0]?.issuedMs).toBe(MAX_COMMANDS + 5);
  });
});

describe("robot voices", () => {
  it("keeps the latest line each robot said, numbered", () => {
    let state = reduceLive(initialLiveState, {
      type: "voice",
      robotId: "guide-1",
      text: "Room full",
      atMs: 1,
    });
    state = reduceLive(state, { type: "voice", robotId: "guide-1", text: "Welcome!", atMs: 2 });
    expect(state.voices.get("guide-1")).toEqual({ seq: 2, text: "Welcome!", atMs: 2 });
  });
});

describe("openAlerts", () => {
  it("lists unresolved alerts, most severe first, newest first within a severity", () => {
    let state = initialLiveState;
    for (const a of [
      alert(1, "warning", 10),
      alert(2, "critical", 5),
      alert(3, "warning", 30),
      alert(4, "critical", 1, true),
    ]) {
      state = reduceLive(state, { type: "alert", alert: a });
    }
    expect(openAlerts(state).map((a) => a.id)).toEqual([2, 3, 1]);
  });

  it("keeps the latest state of each tour and numbers robot speech", () => {
    const conversationId = "00000000-0000-4000-8000-000000000009";
    const tour = {
      conversationId,
      robotId: "guide-2",
      phase: "walking" as const,
      audience: "general" as const,
      plan: { stops: [], minutes: 0, current: 0 },
      phaseEndsMs: null,
      problem: null,
      updatedMs: 0,
    };
    let state = reduceLive(initialLiveState, { type: "tour", tour });
    state = reduceLive(state, { type: "tour", tour: { ...tour, phase: "listening" } });
    expect(state.tours.get(conversationId)?.phase).toBe("listening");

    const line = {
      conversationId,
      robotId: "guide-2",
      kind: "welcome" as const,
      text: "Welcome!",
      artworkId: null,
      atMs: 0,
    };
    for (let i = 0; i < MAX_SPEECH + 5; i++) state = reduceLive(state, { type: "speech", line });
    expect(state.speech).toHaveLength(MAX_SPEECH);
    expect(state.speech.at(-1)?.seq).toBe(MAX_SPEECH + 5);
  });
});
