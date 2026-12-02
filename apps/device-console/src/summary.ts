import type { Envelope } from "@museum/protocol";

const pct = (value: number) => `${Math.round(value)}%`;

function describeEvent(data: { type: string } & Record<string, unknown>): string {
  const details = Object.entries(data)
    .filter(([key]) => key !== "type" && key !== "ts")
    .map(([key, value]) => `${key}=${String(value)}`);
  return [data.type, ...details].join(" ");
}

export function summarize(envelope: Envelope): string {
  switch (envelope.channel) {
    case "status":
      return envelope.data.online
        ? `online${envelope.data.firmware ? ` (${envelope.data.firmware})` : ""}`
        : "offline";
    case "ack":
      return `${envelope.data.status} ${envelope.data.commandId.slice(0, 8)}${envelope.data.detail ? ` (${envelope.data.detail})` : ""}`;
    case "cmd":
      return `${envelope.data.action} ${envelope.data.commandId.slice(0, 8)}`;
    case "event":
      return describeEvent(envelope.data);
    case "beacons":
      return Object.entries(envelope.data.rssi)
        .map(([room, rssi]) => `${room}:${rssi}dBm`)
        .join(" ");
    case "route":
      return envelope.data.legs.map(([turn, drive]) => `turn=${turn} drive=${drive}`).join(", ");
    case "sonar":
      return envelope.data.aheadCm === null ? "clear" : `ahead=${envelope.data.aheadCm}cm`;
  }

  switch (envelope.kind) {
    case "robot": {
      const d = envelope.data;
      const obstacle = d.obstacleCm === null ? "clear" : `${d.obstacleCm}cm`;
      return `${d.state} battery=${pct(d.batteryPct)} room=${d.roomId ?? "unknown"} obstacle=${obstacle} steps=${d.odometry.leftSteps}/${d.odometry.rightSteps}`;
    }
    case "artwork": {
      const d = envelope.data;
      return `${d.temperatureC}°C ${pct(d.humidityPct)}RH ${d.lux}lux vibration=${d.vibrationG}g`;
    }
    case "room": {
      const d = envelope.data;
      const door = d.doorOpen === null ? "" : d.doorOpen ? " door=open" : " door=closed";
      return `visitors=${d.visitors} in=${d.entries} out=${d.exits} motion=${d.motion}${door}`;
    }
  }
}
