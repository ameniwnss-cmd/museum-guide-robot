import { z } from "zod";

export const Id = z.string().regex(/^[a-z0-9][a-z0-9-]{0,63}$/);

const epochMs = z.int().nonnegative();
const seq = z.int().nonnegative();
const commandId = z.uuid();

export const RobotState = z.enum([
  "idle",
  "moving",
  "guiding",
  "paused",
  "charging",
  "fault",
  "emergency-stop",
]);

export const Expression = z.enum([
  "neutral",
  "happy",
  "listening",
  "thinking",
  "speaking",
  "surprised",
  "sad",
]);

export const LightMode = z.enum(["idle", "guiding", "charging", "warning", "fault"]);

export const ChimePattern = z.enum(["attention", "success", "warning"]);

export const RobotTelemetry = z.object({
  seq,
  ts: epochMs,
  state: RobotState,
  batteryPct: z.number().min(0).max(100),
  obstacleCm: z.number().min(0).max(400).nullable(),
  roomId: Id.nullable(),
  odometry: z.object({
    leftSteps: z.int(),
    rightSteps: z.int(),
  }),
});

export const RobotEvent = z.discriminatedUnion("type", [
  z.object({ type: z.literal("emergency-stop"), engaged: z.boolean(), ts: epochMs }),
  z.object({
    type: z.literal("obstacle-stop"),
    distanceCm: z.number().min(0).max(400),
    ts: epochMs,
  }),
  z.object({ type: z.literal("bump"), peakG: z.number().min(0).max(16), ts: epochMs }),
  z.object({ type: z.literal("low-battery"), batteryPct: z.number().min(0).max(100), ts: epochMs }),
  z.object({ type: z.literal("arrived"), target: Id, ts: epochMs }),
]);

export const RobotCommand = z.discriminatedUnion("action", [
  z.object({ action: z.literal("move-to"), commandId, target: Id }),
  z.object({ action: z.literal("stop"), commandId }),
  z.object({ action: z.literal("resume"), commandId }),
  z.object({ action: z.literal("dock"), commandId }),
  z.object({ action: z.literal("set-expression"), commandId, expression: Expression }),
  z.object({ action: z.literal("set-light"), commandId, mode: LightMode }),
  z.object({ action: z.literal("chime"), commandId, pattern: ChimePattern }),
]);

export const BeaconScan = z.object({
  ts: epochMs,
  rssi: z.record(Id, z.number().min(-120).max(0)),
});

export const ArtworkTelemetry = z.object({
  seq,
  ts: epochMs,
  temperatureC: z.number().min(-20).max(60),
  humidityPct: z.number().min(0).max(100),
  lux: z.number().min(0).max(100_000),
  vibrationG: z.number().min(0).max(16),
});

export const ArtworkEvent = z.discriminatedUnion("type", [
  z.object({ type: z.literal("vibration-alarm"), peakG: z.number().min(0).max(16), ts: epochMs }),
  z.object({ type: z.literal("alarm-silenced"), ts: epochMs }),
]);

export const RoomTelemetry = z.object({
  seq,
  ts: epochMs,
  visitors: z.int().min(0).max(1000),
  entries: z.int().nonnegative(),
  exits: z.int().nonnegative(),
  motion: z.boolean(),
  doorOpen: z.boolean().nullable(),
});

export const RoomEvent = z.discriminatedUnion("type", [
  z.object({ type: z.literal("door"), open: z.boolean(), ts: epochMs }),
  z.object({ type: z.literal("counter-reset"), ts: epochMs }),
]);

export const NodeCommand = z.discriminatedUnion("action", [
  z.object({ action: z.literal("set-interval"), commandId, seconds: z.int().min(1).max(3600) }),
  z.object({ action: z.literal("silence-alarm"), commandId }),
  z.object({ action: z.literal("reset-counter"), commandId }),
  z.object({ action: z.literal("ping"), commandId }),
]);

export const CommandAck = z.object({
  commandId,
  status: z.enum(["accepted", "done", "rejected", "failed"]),
  detail: z.string().max(200).optional(),
  ts: epochMs,
});

export const DeviceStatus = z.object({
  online: z.boolean(),
  firmware: z.string().min(1).max(32).optional(),
  ts: epochMs.optional(),
});

export type Id = z.infer<typeof Id>;
export type RobotState = z.infer<typeof RobotState>;
export type Expression = z.infer<typeof Expression>;
export type LightMode = z.infer<typeof LightMode>;
export type ChimePattern = z.infer<typeof ChimePattern>;
export type RobotTelemetry = z.infer<typeof RobotTelemetry>;
export type RobotEvent = z.infer<typeof RobotEvent>;
export type RobotCommand = z.infer<typeof RobotCommand>;
export type BeaconScan = z.infer<typeof BeaconScan>;
export type ArtworkTelemetry = z.infer<typeof ArtworkTelemetry>;
export type ArtworkEvent = z.infer<typeof ArtworkEvent>;
export type RoomTelemetry = z.infer<typeof RoomTelemetry>;
export type RoomEvent = z.infer<typeof RoomEvent>;
export type NodeCommand = z.infer<typeof NodeCommand>;
export type CommandAck = z.infer<typeof CommandAck>;
export type DeviceStatus = z.infer<typeof DeviceStatus>;
