import type { DeviceView } from "@museum/api-contract";
import type { Envelope } from "@museum/protocol";
import type { Venue } from "@museum/venue";

export const STALE_AFTER_MS = 30_000;

function initialView(device: Venue["devices"][number]): DeviceView {
  const base = {
    id: device.id,
    runtime: device.runtime,
    connectivity: "never-seen" as const,
    firmware: null,
    lastSeenMs: null,
    received: 0,
  };
  switch (device.kind) {
    case "robot":
      return { ...base, kind: "robot", place: null, telemetry: null };
    case "artwork":
      return {
        ...base,
        kind: "artwork",
        roomId: device.roomId,
        telemetry: null,
        alarm: false,
        risk: null,
      };
    case "room":
      return { ...base, kind: "room", roomId: device.roomId, telemetry: null };
  }
}

export class DeviceRegistry {
  private readonly devices: Map<string, DeviceView>;

  constructor(venue: Venue) {
    this.devices = new Map(venue.devices.map((device) => [device.id, initialView(device)]));
  }

  views(): DeviceView[] {
    return [...this.devices.values()];
  }

  view(id: string): DeviceView | undefined {
    return this.devices.get(id);
  }

  apply(envelope: Envelope, nowMs: number, retained = false): DeviceView | null {
    const current = this.devices.get(envelope.deviceId);
    if (!current || current.kind !== envelope.kind) return null;
    if (
      envelope.channel === "cmd" ||
      envelope.channel === "beacons" ||
      envelope.channel === "route" ||
      envelope.channel === "sonar"
    ) {
      return null;
    }

    const next = { ...current } as DeviceView;
    const stored = retained && envelope.channel === "status" && !envelope.data.online;
    if (!stored) next.lastSeenMs = nowMs;

    switch (envelope.channel) {
      case "status":
        next.connectivity = envelope.data.online ? "online" : "offline";
        if (envelope.data.firmware) {
          next.firmware = envelope.data.firmware;
          next.runtime = envelope.data.firmware.startsWith("twin") ? "twin" : "wokwi";
        }
        break;
      case "telemetry":
        next.connectivity = "online";
        next.received = current.received + 1;
        next.telemetry = envelope.data as never;
        if (next.kind === "robot" && envelope.kind === "robot") {
          next.place = envelope.data.roomId;
        }
        break;
      case "event":
        next.connectivity = "online";
        if (next.kind === "artwork" && envelope.kind === "artwork") {
          if (envelope.data.type === "vibration-alarm") next.alarm = true;
          if (envelope.data.type === "alarm-silenced") next.alarm = false;
        }
        break;
      case "ack":
        next.connectivity = "online";
        break;
    }

    this.devices.set(next.id, next);
    return next;
  }

  setRisk(id: string, probability: number): DeviceView | null {
    const current = this.devices.get(id);
    if (current?.kind !== "artwork") return null;
    const next = { ...current, risk: probability };
    this.devices.set(id, next);
    return next;
  }

  sweep(nowMs: number): DeviceView[] {
    const stale: DeviceView[] = [];
    for (const device of this.devices.values()) {
      if (device.connectivity !== "online" || device.lastSeenMs === null) continue;
      if (nowMs - device.lastSeenMs <= STALE_AFTER_MS) continue;
      const next = { ...device, connectivity: "offline" as const };
      this.devices.set(next.id, next);
      stale.push(next);
    }
    return stale;
  }
}
