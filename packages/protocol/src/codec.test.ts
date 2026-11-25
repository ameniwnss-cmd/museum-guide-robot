import { describe, expect, it } from "vitest";
import { decode, encode } from "./codec.ts";

const robotTelemetry = {
  seq: 41,
  ts: 1_764_000_000_000,
  state: "guiding",
  batteryPct: 82,
  obstacleCm: 140,
  roomId: "gallery-b",
  odometry: { leftSteps: 12_400, rightSteps: 12_380 },
} as const;

describe("decode", () => {
  it("decodes a valid robot telemetry message", () => {
    const result = decode("museum/robot/guide-1/telemetry", JSON.stringify(robotTelemetry));
    expect(result).toEqual({
      ok: true,
      envelope: {
        kind: "robot",
        deviceId: "guide-1",
        channel: "telemetry",
        data: robotTelemetry,
      },
    });
  });

  it("decodes a robot command by its action", () => {
    const command = {
      action: "move-to",
      commandId: "7d0c4f9e-2f43-4a8b-9a51-3c1f0e6b2d11",
      target: "gallery-d",
    };
    const result = decode("museum/robot/guide-2/cmd", JSON.stringify(command));
    expect(result.ok && result.envelope.data).toEqual(command);
  });

  it("decodes a last-will status without a timestamp", () => {
    const result = decode("museum/artwork/art-d1/status", '{"online":false}');
    expect(result.ok && result.envelope.data).toEqual({ online: false });
  });

  it("rejects an unknown topic", () => {
    expect(decode("museum/robot/guide-1/selfie", "{}")).toEqual({
      ok: false,
      error: "unknown-topic",
    });
  });

  it("rejects malformed JSON", () => {
    expect(decode("museum/room/rn-lobby/telemetry", "{visitors:3")).toEqual({
      ok: false,
      error: "invalid-json",
    });
  });

  it("rejects a payload that breaks the schema and explains why", () => {
    const result = decode(
      "museum/artwork/art-a1/telemetry",
      JSON.stringify({ seq: 1, ts: 1, temperatureC: 21, humidityPct: 140, lux: 40, vibrationG: 0 }),
    );
    expect(result.ok).toBe(false);
    expect(!result.ok && result.error).toBe("invalid-payload");
    expect(!result.ok && result.detail).toMatch(/humidityPct/);
  });

  it("rejects a command with an action the device does not support", () => {
    const result = decode(
      "museum/room/rn-lobby/cmd",
      JSON.stringify({
        action: "move-to",
        commandId: "7d0c4f9e-2f43-4a8b-9a51-3c1f0e6b2d11",
        target: "lobby",
      }),
    );
    expect(!result.ok && result.error).toBe("invalid-payload");
  });
});

describe("encode", () => {
  it("produces a topic and payload that decode back to the same message", () => {
    const encoded = encode("robot", "guide-1", "telemetry", robotTelemetry);
    expect(encoded.topic).toBe("museum/robot/guide-1/telemetry");
    const result = decode(encoded.topic, encoded.payload);
    expect(result.ok && result.envelope.data).toEqual(robotTelemetry);
  });

  it("refuses to send an invalid message", () => {
    expect(() =>
      encode("room", "rn-lobby", "telemetry", {
        seq: 1,
        ts: 1,
        visitors: -4,
        entries: 0,
        exits: 0,
        motion: false,
        doorOpen: null,
      }),
    ).toThrow();
  });

  it("strips fields the schema does not know", () => {
    const encoded = encode("robot", "guide-1", "status", {
      online: true,
      extra: "x",
    } as never);
    expect(JSON.parse(encoded.payload)).toEqual({ online: true });
  });
});
