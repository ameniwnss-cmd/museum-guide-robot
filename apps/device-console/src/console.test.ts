import { decode } from "@museum/protocol";
import { describe, expect, it } from "vitest";
import { parseArgs } from "./args.ts";
import { summarize } from "./summary.ts";

const envelope = (topic: string, data: unknown) => {
  const result = decode(topic, JSON.stringify(data));
  if (!result.ok) throw new Error(`${result.error}: ${result.detail}`);
  return result.envelope;
};

describe("parseArgs", () => {
  it("watches by default", () => {
    expect(parseArgs([])).toEqual({ kind: "watch" });
  });

  it("parses a command with no fields", () => {
    expect(parseArgs(["send", "robot", "guide-1", "dock"])).toEqual({
      kind: "send",
      device: "robot",
      deviceId: "guide-1",
      command: { action: "dock" },
    });
  });

  it("parses key=value fields, turning numbers and booleans into their types", () => {
    const action = parseArgs(["send", "artwork", "art-240", "set-interval", "seconds=10"]);
    expect(action).toMatchObject({ command: { action: "set-interval", seconds: 10 } });
    const move = parseArgs(["send", "robot", "guide-1", "move-to", "target=gallery-243"]);
    expect(move).toMatchObject({ command: { action: "move-to", target: "gallery-243" } });
    const flag = parseArgs(["send", "robot", "guide-1", "x", "on=true", "note=a=b"]);
    expect(flag).toMatchObject({ command: { on: true, note: "a=b" } });
  });

  it("parses beacon strengths", () => {
    expect(parseArgs(["beacons", "guide-1", "gallery-243=-55", "gallery-241=-78"])).toEqual({
      kind: "beacons",
      robotId: "guide-1",
      rssi: { "gallery-243": -55, "gallery-241": -78 },
    });
  });

  it.each([
    [["send", "drone", "d-1", "ping"]],
    [["send", "robot", "guide-1"]],
    [["send", "robot", "guide-1", "target=gallery-243"]],
    [["send", "robot", "guide-1", "move-to", "gallery-243"]],
    [["beacons", "guide-1", "gallery-243"]],
    [["beacons", "guide-1", "gallery-243=loud"]],
    [["fly"]],
  ])("rejects %j", (argv) => {
    expect(() => parseArgs(argv)).toThrow();
  });
});

describe("summarize", () => {
  it("summarizes robot telemetry", () => {
    const summary = summarize(
      envelope("museum/robot/guide-1/telemetry", {
        seq: 1,
        ts: 1,
        state: "moving",
        batteryPct: 81.6,
        obstacleCm: null,
        roomId: "gallery-240",
        odometry: { leftSteps: 40, rightSteps: 40 },
      }),
    );
    expect(summary).toBe("moving battery=82% room=gallery-240 obstacle=clear steps=40");
  });

  it("summarizes room telemetry with and without a door sensor", () => {
    const base = { seq: 1, ts: 1, visitors: 3, entries: 5, exits: 2, motion: true };
    expect(summarize(envelope("museum/room/rn-240/telemetry", { ...base, doorOpen: false }))).toBe(
      "visitors=3 in=5 out=2 motion=true door=closed",
    );
    expect(summarize(envelope("museum/room/rn-241/telemetry", { ...base, doorOpen: null }))).toBe(
      "visitors=3 in=5 out=2 motion=true",
    );
  });

  it("summarizes events with their details", () => {
    expect(
      summarize(
        envelope("museum/artwork/art-240/event", { type: "vibration-alarm", peakG: 0.8, ts: 1 }),
      ),
    ).toBe("vibration-alarm peakG=0.8");
  });

  it("summarizes status and acks", () => {
    expect(summarize(envelope("museum/robot/guide-1/status", { online: false }))).toBe("offline");
    expect(
      summarize(
        envelope("museum/robot/guide-1/ack", {
          commandId: "7d0c4f9e-2f43-4a8b-9a51-3c1f0e6b2d11",
          status: "rejected",
          detail: "not paused",
          ts: 1,
        }),
      ),
    ).toBe("rejected 7d0c4f9e (not paused)");
  });
});
