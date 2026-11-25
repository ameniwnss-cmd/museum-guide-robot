import { describe, expect, it } from "vitest";
import { buildTopic, commandTopic, parseTopic, subscriptionFor } from "./topics.ts";

describe("buildTopic", () => {
  it("builds a topic for a robot channel", () => {
    expect(buildTopic({ kind: "robot", deviceId: "guide-1", channel: "telemetry" })).toBe(
      "museum/robot/guide-1/telemetry",
    );
  });

  it("rejects channels a device kind does not expose", () => {
    expect(() =>
      buildTopic({ kind: "artwork", deviceId: "art-a1", channel: "beacons" } as never),
    ).toThrow(/not valid for artwork/);
  });

  it.each(["Guide-1", "guide/1", "+", "#", "", "-guide"])("rejects unsafe device id %j", (id) => {
    expect(() => buildTopic({ kind: "robot", deviceId: id, channel: "status" })).toThrow(
      /Invalid deviceId/,
    );
  });
});

describe("parseTopic", () => {
  it("round-trips a built topic", () => {
    const address = { kind: "room", deviceId: "rn-lobby", channel: "telemetry" } as const;
    expect(parseTopic(buildTopic(address))).toEqual(address);
  });

  it.each([
    "museum/robot/guide-1",
    "museum/robot/guide-1/telemetry/extra",
    "gallery/robot/guide-1/telemetry",
    "museum/drone/d-1/status",
    "museum/room/rn-lobby/beacons",
    "museum/robot/Guide-1/status",
    "museum/constructor/x/status",
    "museum/robot/guide-1/toString",
  ])("returns null for %s", (topic) => {
    expect(parseTopic(topic)).toBeNull();
  });
});

describe("subscriptionFor", () => {
  it("uses a single-level wildcard for the device", () => {
    expect(subscriptionFor("artwork", "telemetry")).toBe("museum/artwork/+/telemetry");
  });

  it("supports a wildcard kind", () => {
    expect(subscriptionFor("+", "status")).toBe("museum/+/+/status");
  });

  it("rejects a channel the kind does not expose", () => {
    expect(() => subscriptionFor("room", "beacons")).toThrow(/not valid for room/);
  });
});

describe("commandTopic", () => {
  it("points at the device's cmd channel", () => {
    expect(commandTopic("robot", "guide-2")).toBe("museum/robot/guide-2/cmd");
  });
});
