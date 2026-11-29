import type { HistoryPoint } from "@museum/api-contract";
import { WINDOW_MINUTES } from "@museum/conservation";
import type { Venue } from "@museum/venue";
import { MINUTE_MS, type RiskMonitor } from "./monitor.ts";

export interface HistorySource {
  history(
    kind: "artwork" | "room",
    deviceId: string,
    fromMs: number,
    toMs: number,
  ): Promise<HistoryPoint[]>;
}

const BACKFILL_MINUTES = WINDOW_MINUTES + 5;

const value = (point: HistoryPoint, key: string) => point.values[key] ?? null;

export async function backfill(
  monitor: RiskMonitor,
  source: HistorySource,
  venue: Venue,
  nowMs: number,
): Promise<number> {
  const from = nowMs - BACKFILL_MINUTES * MINUTE_MS;
  for (const room of venue.devices.filter((d) => d.kind === "room")) {
    const latest = (await source.history("room", room.id, from, nowMs)).at(-1);
    const visitors = latest ? value(latest, "visitors") : null;
    if (visitors !== null && room.roomId) monitor.observeRoom(room.roomId, visitors);
  }
  let scored = 0;
  for (const device of venue.devices.filter((d) => d.kind === "artwork")) {
    if (!device.roomId) continue;
    for (const point of await source.history("artwork", device.id, from, nowMs)) {
      const temperatureC = value(point, "temperatureC");
      const humidityPct = value(point, "humidityPct");
      const lux = value(point, "lux");
      if (temperatureC === null || humidityPct === null || lux === null) continue;
      const risk = await monitor.observeArtwork(device.id, device.roomId, {
        ts: point.ts,
        temperatureC,
        humidityPct,
        lux,
      });
      if (risk) scored++;
    }
  }
  return scored;
}
