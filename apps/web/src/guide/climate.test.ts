import type { DeviceView } from "@museum/api-contract";
import { describe, expect, it } from "vitest";
import { doorIsOpen, roomClimate, visitorCount } from "./climate.ts";

const base = { runtime: "twin" as const, firmware: null, lastSeenMs: 1, received: 1 };

const artwork = (
  id: string,
  temperatureC: number,
  connectivity: DeviceView["connectivity"] = "online",
): DeviceView => ({
  ...base,
  id,
  connectivity,
  kind: "artwork",
  roomId: "gallery",
  alarm: false,
  risk: null,
  telemetry: { seq: 1, ts: 1, temperatureC, humidityPct: 50, lux: 150, vibrationG: 0 },
});

const counter = (id: string, visitors: number, doorOpen: boolean): DeviceView => ({
  ...base,
  id,
  connectivity: "online",
  kind: "room",
  roomId: "gallery",
  telemetry: { seq: 1, ts: 1, visitors, entries: 0, exits: 0, motion: false, doorOpen },
});

describe("room readings", () => {
  it("takes the middle wall sensor and ignores the ones that are offline", () => {
    const climate = roomClimate([
      artwork("art-1", 31, "offline"),
      artwork("art-2", 20),
      artwork("art-3", 22),
    ]);
    expect(climate).toMatchObject({ temperatureC: 21, sensors: 2 });
    expect(roomClimate([])).toBeNull();
  });

  it("does not count the same visitors twice when two counters watch one door", () => {
    const devices = [counter("rn-1", 12, false), counter("rn-2", 9, true)];
    expect(visitorCount(devices)).toBe(12);
    expect(doorIsOpen(devices)).toBe(true);
    expect(visitorCount([])).toBeNull();
  });
});
