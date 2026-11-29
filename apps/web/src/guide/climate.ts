import type { Alert, DeviceView } from "@museum/api-contract";

type ArtworkNode = Extract<DeviceView, { kind: "artwork" }>;
type RoomNode = Extract<DeviceView, { kind: "room" }>;

export interface RoomClimate {
  readonly temperatureC: number;
  readonly humidityPct: number;
  readonly lux: number;
  readonly sensors: number;
}

function median(values: readonly number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  const upper = sorted[middle] ?? 0;
  return sorted.length % 2 === 1 ? upper : ((sorted[middle - 1] ?? 0) + upper) / 2;
}

export function roomClimate(devices: readonly DeviceView[]): RoomClimate | null {
  const readings = devices.flatMap((d) =>
    d.kind === "artwork" && d.connectivity === "online" && d.telemetry ? [d.telemetry] : [],
  );
  if (readings.length === 0) return null;
  return {
    temperatureC: median(readings.map((r) => r.temperatureC)),
    humidityPct: median(readings.map((r) => r.humidityPct)),
    lux: median(readings.map((r) => r.lux)),
    sensors: readings.length,
  };
}

const online = (d: DeviceView): d is RoomNode => d.kind === "room" && d.connectivity === "online";

export function visitorCount(devices: readonly DeviceView[]): number | null {
  const counts = devices.filter(online).flatMap((d) => (d.telemetry ? [d.telemetry.visitors] : []));
  return counts.length === 0 ? null : Math.max(...counts);
}

export function doorIsOpen(devices: readonly DeviceView[]): boolean {
  return devices.filter(online).some((d) => d.telemetry?.doorOpen === true);
}

const LIVE_READINGS: Partial<Record<Alert["kind"], "temperatureC" | "humidityPct" | "lux">> = {
  temperature: "temperatureC",
  humidity: "humidityPct",
  light: "lux",
};

export function liveMessage(alert: Alert, devices: readonly DeviceView[]): string {
  const field = LIVE_READINGS[alert.kind];
  const node = devices.find((d) => d.id === alert.deviceId);
  if (!field || node?.kind !== "artwork" || !node.telemetry) return alert.message;
  const value = Math.round(node.telemetry[field] * 10) / 10;
  return alert.message.replace(/(temperature|humidity|light) [\d.]+/, `$1 ${value}`);
}

export const isArtworkNode = (d: DeviceView): d is ArtworkNode => d.kind === "artwork";
