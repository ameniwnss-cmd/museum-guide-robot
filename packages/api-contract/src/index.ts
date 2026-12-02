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
    place: Id.nullable(),
    telemetry: RobotTelemetry.nullable(),
  }),
  z.object({
    ...deviceBase,
    kind: z.literal("artwork"),
    roomId: Id,
    telemetry: ArtworkTelemetry.nullable(),
    alarm: z.boolean(),
    risk: z.number().min(0).max(1).nullable(),
  }),
  z.object({
    ...deviceBase,
    kind: z.literal("room"),
    roomId: Id,
    telemetry: RoomTelemetry.nullable(),
  }),
]);

export function roomOf(device: DeviceView): string | null {
  return device.kind === "robot" ? null : device.roomId;
}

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
  "staff-call",
  "conservation-risk",
  "hvac-failure",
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
  knowledge: z.boolean(),
  rejectedMessages: z.int().nonnegative(),
});

export const KnowledgeHit = z.object({
  artworkId: z.int().positive(),
  title: z.string(),
  artist: z.string().nullable(),
  exhibitId: Id.nullable(),
  aicGallery: Id,
  kind: z.enum(["facts", "description"]),
  excerpt: z.string(),
  score: z.number(),
});

export const KnowledgeAnswer = z.object({
  query: z.string(),
  confident: z.boolean(),
  hits: z.array(KnowledgeHit),
});

export const TourStop = z.object({
  artworkId: z.int().positive(),
  title: z.string(),
  artist: z.string().nullable(),
  exhibitId: Id,
  minutes: z.number().positive(),
});

export const TourPlan = z.object({
  stops: z.array(TourStop),
  minutes: z.number().nonnegative(),
  current: z.int().nonnegative(),
  express: z.boolean().optional(),
  words: z.int().positive().optional(),
  speedMps: z.number().positive().optional(),
});

export const Audience = z.enum(["general", "children", "expert"]);

export const LikedWork = z.object({
  artworkId: z.int().positive(),
  title: z.string(),
  artist: z.string().nullable(),
});

export const VisitorProfile = z.object({
  audience: Audience,
  liked: z.array(LikedWork),
  notes: z.array(z.string()),
  brief: z.boolean(),
});

export const TourPhase = z.enum([
  "walking",
  "presenting",
  "listening",
  "answering",
  "paused",
  "waiting",
  "finished",
]);

export const TourState = z.object({
  conversationId: z.uuid(),
  robotId: Id,
  phase: TourPhase,
  plan: TourPlan,
  audience: Audience,
  phaseEndsMs: z.number().nullable(),
  problem: z.string().nullable(),
  updatedMs: z.number(),
});

export const SpeechKind = z.enum([
  "welcome",
  "transition",
  "presentation",
  "resume",
  "reply",
  "notice",
  "goodbye",
]);

export const SpeechLine = z.object({
  conversationId: z.uuid(),
  robotId: Id,
  kind: SpeechKind,
  text: z.string(),
  artworkId: z.int().positive().nullable(),
  atMs: z.number(),
});

export const TourAction = z.enum(["continue", "back", "pause", "resume", "end"]);

export const LiveMessage = z.discriminatedUnion("type", [
  z.object({
    type: z.literal("snapshot"),
    devices: z.array(DeviceView),
    alerts: z.array(Alert),
    commands: z.array(CommandRecord),
    tours: z.array(TourState),
  }),
  z.object({ type: z.literal("device"), device: DeviceView }),
  z.object({ type: z.literal("alert"), alert: Alert }),
  z.object({ type: z.literal("command"), command: CommandRecord }),
  z.object({ type: z.literal("tour"), tour: TourState }),
  z.object({ type: z.literal("speech"), line: SpeechLine }),
  z.object({
    type: z.literal("voice"),
    robotId: Id,
    text: z.string(),
    atMs: z.number(),
    urgent: z.boolean().optional(),
  }),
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
export type KnowledgeHit = z.infer<typeof KnowledgeHit>;
export type KnowledgeAnswer = z.infer<typeof KnowledgeAnswer>;
export type LiveMessage = z.infer<typeof LiveMessage>;

export interface Band {
  readonly low: number;
  readonly high: number;
  readonly criticalLow: number;
  readonly criticalHigh: number;
  readonly margin: number;
}

export const HARDWARE_DEMO_CAPACITY = 3;

export const capacityFor = (device: { runtime: string }, roomCapacity: number) =>
  device.runtime === "wokwi" ? Math.min(roomCapacity, HARDWARE_DEMO_CAPACITY) : roomCapacity;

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
      place: Id.nullable(),
      target: Id.nullable(),
      runtime: Runtime,
      heading: z.number().optional(),
      waiting: z.boolean().optional(),
      sensorCm: z.number().nullable().optional(),
    }),
  ),
  visitors: z.array(
    z.object({
      ...Position,
      id: z.int().nonnegative(),
      look: z.int().nonnegative(),
      touching: z.boolean(),
    }),
  ),
  rooms: z.array(
    z.object({
      id: Id,
      temperatureC: z.number(),
      humidityPct: z.number(),
      lux: z.number(),
      visitors: z.int().nonnegative(),
      queue: z.int().nonnegative(),
      assist: z.object({ climate: z.boolean(), blinds: z.boolean() }),
    }),
  ),
  faults: z.array(Fault),
});

export type FaultKind = z.infer<typeof FaultKind>;
export type FaultRequest = z.infer<typeof FaultRequest>;
export type Fault = z.infer<typeof Fault>;
export type WorldSnapshot = z.infer<typeof WorldSnapshot>;

export const TraceStep = z.discriminatedUnion("type", [
  z.object({ type: z.literal("visitor"), atMs: z.number(), text: z.string() }),
  z.object({
    type: z.literal("model"),
    atMs: z.number(),
    model: z.string(),
    ms: z.number().nonnegative(),
    promptTokens: z.int().nonnegative(),
    completionTokens: z.int().nonnegative(),
    reasoning: z.string().nullable(),
    toolCalls: z.array(z.object({ name: z.string(), arguments: z.string() })),
  }),
  z.object({
    type: z.literal("tool"),
    atMs: z.number(),
    name: z.string(),
    arguments: z.unknown(),
    ok: z.boolean(),
    result: z.unknown(),
    ms: z.number().nonnegative(),
  }),
  z.object({ type: z.literal("reply"), atMs: z.number(), text: z.string() }),
  z.object({ type: z.literal("error"), atMs: z.number(), message: z.string() }),
  z.object({
    type: z.literal("robot"),
    atMs: z.number(),
    kind: SpeechKind,
    text: z.string(),
    artworkId: z.int().positive().nullable(),
  }),
  z.object({
    type: z.literal("tour"),
    atMs: z.number(),
    event: z.string(),
    detail: z.string().nullable(),
  }),
]);

export const RecognitionCandidate = z.object({
  artworkId: z.int().positive(),
  title: z.string(),
  artist: z.string().nullable(),
  exhibitId: Id.nullable(),
  similarity: z.number(),
});

export const RecognitionResult = z.object({
  match: RecognitionCandidate.nullable(),
  candidates: z.array(RecognitionCandidate),
});

export const ConversationStart = z.object({ robotId: Id });
export const VisitorMessage = z.object({ text: z.string().trim().min(1).max(1000) });

export const TurnResult = z.object({
  conversationId: z.uuid(),
  reply: z.string(),
  steps: z.array(TraceStep),
  tour: TourPlan.nullable(),
  profile: VisitorProfile,
});

export const ConversationSummary = z.object({
  id: z.uuid(),
  robotId: Id,
  startedMs: z.number(),
  turns: z.int().nonnegative(),
  robotLines: z.int().nonnegative(),
  firstQuestion: z.string().nullable(),
});

export const ConversationDetail = ConversationSummary.extend({ steps: z.array(TraceStep) });

export type RecognitionCandidate = z.infer<typeof RecognitionCandidate>;
export type RecognitionResult = z.infer<typeof RecognitionResult>;
export type TourStop = z.infer<typeof TourStop>;
export type TourPlan = z.infer<typeof TourPlan>;
export type TourPhase = z.infer<typeof TourPhase>;
export type TourState = z.infer<typeof TourState>;
export type SpeechKind = z.infer<typeof SpeechKind>;
export type Audience = z.infer<typeof Audience>;
export type LikedWork = z.infer<typeof LikedWork>;
export type VisitorProfile = z.infer<typeof VisitorProfile>;
export type SpeechLine = z.infer<typeof SpeechLine>;
export type TourAction = z.infer<typeof TourAction>;
export type TraceStep = z.infer<typeof TraceStep>;
export type ConversationStart = z.infer<typeof ConversationStart>;
export type VisitorMessage = z.infer<typeof VisitorMessage>;
export type TurnResult = z.infer<typeof TurnResult>;
export type ConversationSummary = z.infer<typeof ConversationSummary>;
export type ConversationDetail = z.infer<typeof ConversationDetail>;
