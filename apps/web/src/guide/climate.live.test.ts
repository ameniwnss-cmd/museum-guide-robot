import type { Alert, DeviceView } from "@museum/api-contract";
import { describe, expect, it } from "vitest";
import { liveMessage } from "./climate.ts";

const alert = {
  kind: "temperature",
  deviceId: "art-1",
  message: "Gallery: temperature 29.9°C, safe range 18–24°C",
} as Alert;
const painting = {
  kind: "artwork",
  id: "art-1",
  telemetry: { temperatureC: 30.71, humidityPct: 50, lux: 150 },
} as DeviceView;

describe("liveMessage", () => {
  it("shows the latest reading and leaves the safe range alone", () => {
    expect(liveMessage(alert, [painting])).toBe("Gallery: temperature 30.7°C, safe range 18–24°C");
  });

  it("keeps the original text when there is no reading", () => {
    expect(liveMessage(alert, [])).toBe(alert.message);
  });
});
