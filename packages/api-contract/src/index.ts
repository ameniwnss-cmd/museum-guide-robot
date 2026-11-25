import { ArtworkTelemetry, Id, RobotTelemetry, RoomTelemetry } from "@museum/protocol";
import { z } from "zod";

export const Connectivity = z.enum(["online", "offline", "never-seen"]);
export const Runtime = z.enum(["wokwi", "twin"]);

const deviceBase = {
  id: Id,
  runtime: Runtime,
  connectivity: Connectivity,
  firmware: z.string().nullable(),
  lastSeenMs: z.number().nullable(),
  received: z.int().nonnegative(),
};

export const DeviceView = z.discriminatedUnion("kind", [
  z.object({
    ...deviceBase,
    kind: z.literal("robot"),
    roomId: Id.nullable(),
    telemetry: RobotTelemetry.nullable(),
  }),
  z.object({
    ...deviceBase,
    kind: z.literal("artwork"),
    roomId: Id,
    telemetry: ArtworkTelemetry.nullable(),
    alarm: z.boolean(),
  }),
  z.object({
    ...deviceBase,
    kind: z.literal("room"),
    roomId: Id,
    telemetry: RoomTelemetry.nullable(),
  }),
]);

export const AlertSeverity = z.enum(["info", "warning", "critical"]);

export const AlertKind = z.enum([
  "temperature",
  "humidity",
  "light",
  "vibration",
  "emergency-stop",
  "low-battery",
  "bump",
  "obstacle",
  "room-crowded",
  "device-offline",
]);

export const Alert = z.object({
  id: z.int().positive(),
  kind: AlertKind,
  severity: AlertSeverity,
  deviceId: Id,
  roomId: Id.nullable(),
  message: z.string().min(1),
  raisedMs: z.number(),
  resolvedMs: z.number().nullable(),
  acknowledgedMs: z.number().nullable(),
});

export const CommandStatus = z.enum(["sent", "accepted", "done", "rejected", "failed", "timeout"]);

export const CommandRequest = z.looseObject({ action: z.string().min(1).max(64) });

export const CommandRecord = z.object({
  commandId: z.uuid(),
  deviceId: Id,
  action: z.string(),
  payload: z.record(z.string(), z.unknown()),
  status: CommandStatus,
  detail: z.string().nullable(),
  issuedMs: z.number(),
  updatedMs: z.number(),
});

export const HistoryPoint = z.object({
  ts: z.number(),
  values: z.record(z.string(), z.number().nullable()),
});

export const Health = z.object({
  status: z.literal("ok"),
  database: z.boolean(),
  broker: z.boolean(),
  rejectedMessages: z.int().nonnegative(),
});

export const LiveMessage = z.discriminatedUnion("type", [
  z.object({
    type: z.literal("snapshot"),
    devices: z.array(DeviceView),
    alerts: z.array(Alert),
    commands: z.array(CommandRecord),
  }),
  z.object({ type: z.literal("device"), device: DeviceView }),
  z.object({ type: z.literal("alert"), alert: Alert }),
  z.object({ type: z.literal("command"), command: CommandRecord }),
]);

export const TERMINAL_COMMAND_STATUSES: ReadonlySet<CommandStatus> = new Set([
  "done",
  "rejected",
  "failed",
  "timeout",
]);

export type Connectivity = z.infer<typeof Connectivity>;
export type Runtime = z.infer<typeof Runtime>;
export type DeviceView = z.infer<typeof DeviceView>;
export type AlertSeverity = z.infer<typeof AlertSeverity>;
export type AlertKind = z.infer<typeof AlertKind>;
export type Alert = z.infer<typeof Alert>;
export type CommandStatus = z.infer<typeof CommandStatus>;
export type CommandRequest = z.infer<typeof CommandRequest>;
export type CommandRecord = z.infer<typeof CommandRecord>;
export type HistoryPoint = z.infer<typeof HistoryPoint>;
export type Health = z.infer<typeof Health>;
export type LiveMessage = z.infer<typeof LiveMessage>;

export interface Band {
  readonly low: number;
  readonly high: number;
  readonly criticalLow: number;
  readonly criticalHigh: number;
  readonly margin: number;
}

export const PAINTING_LIMITS = {
  temperature: { low: 18, high: 24, criticalLow: 15, criticalHigh: 28, margin: 0.5 },
  humidity: { low: 40, high: 60, criticalLow: 35, criticalHigh: 65, margin: 2 },
  light: { low: 0, high: 300, criticalLow: 0, criticalHigh: 600, margin: 25 },
} as const satisfies Record<string, Band>;

export function bandSeverity(value: number, band: Band, active = false): AlertSeverity | null {
  if (value < band.criticalLow || value > band.criticalHigh) return "critical";
  if (value < band.low || value > band.high) return "warning";
  const lowEdge = band.low > 0 ? band.low + band.margin : band.low;
  if (active && (value < lowEdge || value > band.high - band.margin)) return "warning";
  return null;
}

export const FaultKind = z.enum(["hvac-failure", "sunlight", "touch", "crowd"]);
export const LASTING_FAULTS: ReadonlySet<FaultKind> = new Set(["hvac-failure", "sunlight"]);

export const FaultRequest = z.object({ kind: FaultKind, roomId: Id });

export const Fault = z.object({
  id: z.int().positive(),
  kind: FaultKind,
  roomId: Id,
  startedMs: z.number(),
});

const Position = { x: z.number(), y: z.number() };

export const WorldSnapshot = z.object({
  ts: z.number(),
  speed: z.number().positive(),
  clockMinutes: z.number().min(0).lt(1440),
  open: z.boolean(),
  robots: z.array(
    z.object({
      ...Position,
      id: Id,
      state: z.string(),
      roomId: Id.nullable(),
      target: Id.nullable(),
      runtime: Runtime,
    }),
  ),
  visitors: z.array(
    z.object({ ...Position, id: z.int().nonnegative(), look: z.int().nonnegative() }),
  ),
  rooms: z.array(
    z.object({
      id: Id,
      temperatureC: z.number(),
      humidityPct: z.number(),
      lux: z.number(),
      visitors: z.int().nonnegative(),
    }),
  ),
  faults: z.array(Fault),
});

export type FaultKind = z.infer<typeof FaultKind>;
export type FaultRequest = z.infer<typeof FaultRequest>;
export type Fault = z.infer<typeof Fault>;
export type WorldSnapshot = z.infer<typeof WorldSnapshot>;
