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

export const MIN_SPEED_MPS = 0.3;
export const DEFAULT_SPEED_MPS = 1;
export const MAX_SPEED_MPS = 2;
const Speed = z.number().min(MIN_SPEED_MPS).max(MAX_SPEED_MPS);

export const MAX_MESSAGE_CHARS = 40;
const ScreenMessage = z.string().max(MAX_MESSAGE_CHARS);

export const AssistMode = z.enum(["climate", "blinds"]);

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
  speedMps: Speed.optional(),
  message: ScreenMessage.optional(),
  awaiting: z.object({ commandId, target: Id }).optional(),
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
  z.object({ action: z.literal("set-speed"), commandId, metresPerSecond: Speed }),
  z.object({ action: z.literal("show-message"), commandId, text: ScreenMessage }),
]);

export const BeaconScan = z.object({
  ts: epochMs,
  rssi: z.record(Id, z.number().min(-120).max(0)),
});

export const MAX_ROUTE_LEGS = 32;

export const RobotRoute = z.object({
  ts: epochMs,
  commandId,
  legs: z.array(z.tuple([z.int(), z.int().nonnegative()])).max(MAX_ROUTE_LEGS),
});

export const RobotSonar = z.object({
  ts: epochMs,
  aheadCm: z.number().min(0).max(400).nullable(),
  atSteps: z.int(),
  cmPerStep: z.number().positive(),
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
  waiting: z.int().min(0).max(1000).optional(),
  group: z.int().min(0).max(1000).optional(),
  hvacFault: z.boolean().optional(),
  assist: z.object({ climate: z.boolean(), blinds: z.boolean() }).optional(),
  approaching: z.boolean().optional(),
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
  z.object({ action: z.literal("set-assist"), commandId, mode: AssistMode, on: z.boolean() }),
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
export type AssistMode = z.infer<typeof AssistMode>;
export type RobotTelemetry = z.infer<typeof RobotTelemetry>;
export type RobotEvent = z.infer<typeof RobotEvent>;
export type RobotCommand = z.infer<typeof RobotCommand>;
export type BeaconScan = z.infer<typeof BeaconScan>;
export type RobotRoute = z.infer<typeof RobotRoute>;
export type RobotSonar = z.infer<typeof RobotSonar>;
export type ArtworkTelemetry = z.infer<typeof ArtworkTelemetry>;
export type ArtworkEvent = z.infer<typeof ArtworkEvent>;
export type RoomTelemetry = z.infer<typeof RoomTelemetry>;
export type RoomEvent = z.infer<typeof RoomEvent>;
export type NodeCommand = z.infer<typeof NodeCommand>;
export type CommandAck = z.infer<typeof CommandAck>;
export type DeviceStatus = z.infer<typeof DeviceStatus>;
