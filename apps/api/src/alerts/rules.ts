import {
  type AlertKind,
  type AlertSeverity,
  type Band,
  bandSeverity,
  capacityFor,
  type DeviceView,
  PAINTING_LIMITS,
  roomOf,
} from "@museum/api-contract";
import { artworkById } from "@museum/collection";
import type { Envelope } from "@museum/protocol";
import { museum, type Room } from "@museum/venue";

export interface Condition {
  readonly key: string;
  readonly kind: AlertKind;
  readonly severity: AlertSeverity;
  readonly deviceId: string;
  readonly roomId: string | null;
  readonly message: string;
}

export interface Desired {
  readonly key: string;
  readonly condition: Condition | null;
}

export const LOW_BATTERY_PCT = 20;
export const BATTERY_RECOVERED_PCT = 25;
export const CROWD_CLEAR_RATIO = 0.9;

export const keyFor = (kind: AlertKind, deviceId: string) => `${kind}:${deviceId}`;

export function watchedTitle(deviceId: string): string {
  const node = museum.devices.find((d) => d.id === deviceId);
  const exhibit =
    node?.kind === "artwork" ? museum.exhibits.find((e) => e.id === node.exhibitId) : undefined;
  const title = exhibit ? artworkById(exhibit.artworkId)?.title : undefined;
  return title ? `"${title}"` : "a painting";
}

const format = (value: number, unit: string) => `${Math.round(value * 10) / 10}${unit}`;

function bandCondition(
  kind: AlertKind,
  label: string,
  unit: string,
  value: number,
  band: Band,
  device: DeviceView,
  room: Room | undefined,
  isActive: (key: string) => boolean,
): Desired {
  const key = keyFor(kind, device.id);
  const severity = bandSeverity(value, band, isActive(key));
  if (!severity) return { key, condition: null };
  const where = room?.name ?? roomOf(device) ?? device.id;
  const range = band.low > 0 ? `${band.low}–${band.high}${unit}` : `up to ${band.high}${unit}`;
  return {
    key,
    condition: {
      key,
      kind,
      severity,
      deviceId: device.id,
      roomId: roomOf(device),
      message: `${where}: ${label} ${format(value, unit)}, safe range ${range}`,
    },
  };
}

export function evaluate(
  device: DeviceView,
  room: Room | undefined,
  isActive: (key: string) => boolean,
): Desired[] {
  const where = room?.name ?? roomOf(device);
  const offlineKey = keyFor("device-offline", device.id);
  const desired: Desired[] = [
    {
      key: offlineKey,
      condition:
        device.connectivity === "offline"
          ? {
              key: offlineKey,
              kind: "device-offline",
              severity: "warning",
              deviceId: device.id,
              roomId: roomOf(device),
              message: `${device.id} is offline`,
            }
          : null,
    },
  ];

  if (device.kind === "artwork") {
    const t = device.telemetry;
    if (t && room?.climate === "paintings") {
      const limits = PAINTING_LIMITS;
      desired.push(
        bandCondition(
          "temperature",
          "temperature",
          "°C",
          t.temperatureC,
          limits.temperature,
          device,
          room,
          isActive,
        ),
        bandCondition(
          "humidity",
          "humidity",
          "%",
          t.humidityPct,
          limits.humidity,
          device,
          room,
          isActive,
        ),
        bandCondition("light", "light", " lux", t.lux, limits.light, device, room, isActive),
      );
    }
    const key = keyFor("vibration", device.id);
    desired.push({
      key,
      condition: device.alarm
        ? {
            key,
            kind: "vibration",
            severity: "critical",
            deviceId: device.id,
            roomId: roomOf(device),
            message: `Someone is touching ${watchedTitle(device.id)}`,
          }
        : null,
    });
  }

  if (device.kind === "robot" && device.telemetry) {
    const t = device.telemetry;
    const stopKey = keyFor("emergency-stop", device.id);
    desired.push({
      key: stopKey,
      condition:
        t.state === "emergency-stop"
          ? {
              key: stopKey,
              kind: "emergency-stop",
              severity: "critical",
              deviceId: device.id,
              roomId: roomOf(device),
              message: `${device.id}: emergency stop engaged`,
            }
          : null,
    });

    const batteryKey = keyFor("low-battery", device.id);
    const limit = isActive(batteryKey) ? BATTERY_RECOVERED_PCT : LOW_BATTERY_PCT;
    desired.push({
      key: batteryKey,
      condition:
        t.batteryPct < limit
          ? {
              key: batteryKey,
              kind: "low-battery",
              severity: "warning",
              deviceId: device.id,
              roomId: roomOf(device),
              message: `${device.id}: battery at ${Math.round(t.batteryPct)}%`,
            }
          : null,
    });
  }

  if (device.kind === "room" && device.telemetry) {
    const online = device.connectivity !== "offline";
    const key = keyFor("hvac-failure", device.id);
    const covered = device.telemetry.assist?.climate ?? false;
    desired.push({
      key,
      condition:
        online && device.telemetry.hvacFault
          ? {
              key,
              kind: "hvac-failure",
              severity: covered ? "info" : "critical",
              deviceId: device.id,
              roomId: roomOf(device),
              message: covered
                ? `${where}: air conditioning is down, the climate unit is running`
                : `${where}: the air conditioning has failed`,
            }
          : null,
    });
  }

  if (device.kind === "room" && device.telemetry && room && room.capacity > 0) {
    const key = keyFor("room-crowded", device.id);
    const capacity = capacityFor(device, room.capacity);
    const limit = isActive(key) ? capacity * CROWD_CLEAR_RATIO : capacity;
    const visitors = device.telemetry.visitors;
    desired.push({
      key,
      condition:
        device.connectivity !== "offline" && visitors > limit
          ? {
              key,
              kind: "room-crowded",
              severity: "warning",
              deviceId: device.id,
              roomId: roomOf(device),
              message: `${room.name}: ${visitors} visitors, capacity ${capacity}`,
            }
          : null,
    });
  }

  return desired;
}

export function eventCondition(envelope: Envelope, roomId: string | null): Condition | null {
  if (envelope.kind !== "robot" || envelope.channel !== "event") return null;
  const { deviceId, data } = envelope;
  if (data.type === "bump") {
    return {
      key: keyFor("bump", deviceId),
      kind: "bump",
      severity: "warning",
      deviceId,
      roomId,
      message: `${deviceId}: bump detected (${Math.round(data.peakG * 10) / 10} g)`,
    };
  }
  if (data.type === "obstacle-stop") {
    return {
      key: keyFor("obstacle", deviceId),
      kind: "obstacle",
      severity: "info",
      deviceId,
      roomId,
      message: `${deviceId}: stopped for an obstacle at ${Math.round(data.distanceCm)} cm`,
    };
  }
  return null;
}
