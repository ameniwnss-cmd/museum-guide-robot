import websocket from "@fastify/websocket";
import {
  CommandRequest,
  ConversationStart,
  type Health,
  type LiveMessage,
  type RecognitionCandidate,
  TourAction,
  type TourState,
  VisitorMessage,
} from "@museum/api-contract";
import { StaffAuth } from "@museum/api-contract/auth";
import { artworkById } from "@museum/collection";
import { Id } from "@museum/protocol";
import type { Venue } from "@museum/venue";
import type { ArtworkRecognizer, Match } from "@museum/vision";
import Fastify, { type FastifyBaseLogger, type FastifyReply, type FastifyRequest } from "fastify";
import { z } from "zod";
import {
  type ConversationService,
  type ConversationStore,
  NoTourError,
  UnknownConversationError,
  UnknownRobotError,
} from "./agent/conversations.ts";
import { RateLimitedError } from "./agent/llm.ts";
import { MAX_SPOKEN_CHARS, type Transcriber, type Voice } from "./agent/speech.ts";
import { InvalidCommandError } from "./commands/book.ts";
import type { PostgresStore } from "./db/store.ts";
import { type KnowledgeSearch, toAnswer } from "./knowledge/search.ts";
import { type Operations, UnknownDeviceError } from "./operations.ts";
import { TourError } from "./tour/director.ts";

export type QueryStore = Pick<
  PostgresStore,
  "history" | "recentAlerts" | "recentCommands" | "healthy"
>;

export interface ServerDependencies {
  readonly venue: Venue;
  readonly operations: Operations;
  readonly store: QueryStore;
  readonly brokerConnected: () => boolean;
  readonly knowledge?: () => KnowledgeSearch | null;
  readonly conversations?: {
    readonly service: ConversationService | null;
    readonly store: ConversationStore;
  };
  readonly transcriber?: Transcriber | null;
  readonly voice?: () => Voice | null;
  readonly recognizer?: () => ArtworkRecognizer | null;
  readonly artworkImage?: (artworkId: number) => Promise<Buffer | null>;
  readonly tours?: () => TourState[];
  readonly now: () => number;
  readonly logger?: FastifyBaseLogger;
  readonly auth?: StaffAuth;
}

export interface LiveHub {
  broadcast(message: LiveMessage): void;
}

const DeviceParams = z.object({ id: Id });
const ArtworkParams = z.object({ id: z.coerce.number().int().positive() });
const SpeakRequest = z.object({
  text: z.string().trim().min(1).max(MAX_SPOKEN_CHARS),
  robotId: Id,
});
const AlertParams = z.object({ id: z.coerce.number().int().positive() });
const HistoryQuery = z.object({ minutes: z.coerce.number().int().min(1).max(1440).default(60) });
const LimitQuery = z.object({ limit: z.coerce.number().int().min(1).max(500).default(50) });
const ConversationParams = z.object({ id: z.uuid() });
const VoiceParams = z.object({ id: z.uuid(), state: z.enum(["queued", "started", "finished"]) });
const TourActionParams = z.object({ id: z.uuid(), action: TourAction });
const SearchQuery = z.object({
  q: z.string().trim().min(1).max(300),
  limit: z.coerce.number().int().min(1).max(10).default(5),
});

function describeMatch(venue: Venue, match: Match): RecognitionCandidate[] {
  const artwork = artworkById(match.artworkId);
  if (!artwork) return [];
  return [
    {
      artworkId: artwork.id,
      title: artwork.title,
      artist: artwork.artist,
      exhibitId: venue.exhibits.find((e) => e.artworkId === artwork.id)?.id ?? null,
      similarity: match.similarity,
    },
  ];
}

export const SIGN_IN_ATTEMPTS = 5;
export const SIGN_IN_WINDOW_MS = 60_000;
const SignIn = z.object({ user: z.string().max(64), password: z.string().max(200) });
const STAFF_MESSAGES: ReadonlySet<LiveMessage["type"]> = new Set(["alert", "command"]);

export const MAX_AUDIO_BYTES = 10 * 1024 * 1024;
export const SNAPSHOT_ALERTS = 100;
export const SNAPSHOT_COMMANDS = 50;

export async function buildServer(deps: ServerDependencies) {
  const { operations, store, venue } = deps;
  const knowledge = deps.knowledge ?? (() => null);
  const app = Fastify(deps.logger ? { loggerInstance: deps.logger } : {});
  await app.register(websocket);
  app.addContentTypeParser(
    /^(audio|image)\//,
    { parseAs: "buffer", bodyLimit: MAX_AUDIO_BYTES },
    (_request, body, done) => done(null, body),
  );
  const auth = deps.auth ?? new StaffAuth();
  const sockets = new Map<{ send(data: string): void }, number>();
  const failures = new Map<string, number[]>();

  const staffOnly = {
    preHandler: async (request: FastifyRequest, reply: FastifyReply) => {
      if (!auth.isStaff(request.headers.cookie)) {
        return reply.code(401).send({ error: "staff-only" });
      }
    },
  };

  const hub: LiveHub = {
    broadcast(message) {
      const data = JSON.stringify(message);
      const staffMessage = STAFF_MESSAGES.has(message.type);
      for (const [socket, staffUntil] of sockets) {
        if (!staffMessage || staffUntil > deps.now()) socket.send(data);
      }
    },
  };

  app.get("/api/auth/me", (request) => ({
    staff: auth.isStaff(request.headers.cookie),
    configured: auth.canSignIn,
  }));

  app.post("/api/auth/login", async (request, reply) => {
    const body = SignIn.safeParse(request.body);
    if (!body.success) return reply.code(400).send({ error: "invalid-request" });
    if (!auth.canSignIn) return reply.code(503).send({ error: "not-configured" });
    const since = deps.now() - SIGN_IN_WINDOW_MS;
    const recent = (failures.get(request.ip) ?? []).filter((at) => at > since);
    if (recent.length >= SIGN_IN_ATTEMPTS) {
      return reply.code(429).send({ error: "too-many-attempts" });
    }
    const setCookie = auth.signIn(body.data.user, body.data.password);
    if (!setCookie) {
      failures.set(request.ip, [...recent, deps.now()]);
      return reply.code(401).send({ error: "wrong-credentials" });
    }
    failures.delete(request.ip);
    return reply.header("set-cookie", setCookie).send({ staff: true, configured: true });
  });

  app.post("/api/auth/logout", async (_request, reply) =>
    reply.header("set-cookie", auth.signOut()).send({ staff: false, configured: auth.canSignIn }),
  );

  app.get(
    "/api/health",
    async (): Promise<Health> => ({
      status: "ok",
      database: await store.healthy(),
      broker: deps.brokerConnected(),
      knowledge: knowledge() !== null,
      rejectedMessages: operations.rejectedMessages,
    }),
  );

  app.get("/api/knowledge/search", async (request, reply) => {
    const query = SearchQuery.safeParse(request.query);
    if (!query.success) return reply.code(400).send({ error: "invalid-request" });
    const searcher = knowledge();
    if (!searcher) return reply.code(503).send({ error: "knowledge-loading" });
    const passages = await searcher.search(query.data.q, { limit: query.data.limit });
    return toAnswer(query.data.q, passages);
  });

  app.get("/api/venue", () => venue);

  app.get("/api/artworks/:id/image", async (request, reply) => {
    const params = ArtworkParams.safeParse(request.params);
    if (!params.success) return reply.code(400).send({ error: "invalid-request" });
    const image = await deps.artworkImage?.(params.data.id);
    if (!image) return reply.code(404).send({ error: "no-image" });
    return reply
      .header("content-type", "image/jpeg")
      .header("cache-control", "public, max-age=86400")
      .send(image);
  });

  app.get("/api/devices", () => operations.registry.views());

  app.get("/api/devices/:id/history", staffOnly, async (request, reply) => {
    const params = DeviceParams.safeParse(request.params);
    const query = HistoryQuery.safeParse(request.query);
    if (!params.success || !query.success)
      return reply.code(400).send({ error: "invalid-request" });
    const device = operations.registry.view(params.data.id);
    if (!device) return reply.code(404).send({ error: "unknown-device" });
    const until = deps.now();
    return store.history(device.kind, device.id, until - query.data.minutes * 60_000, until);
  });

  app.get("/api/alerts", staffOnly, async (request, reply) => {
    const query = LimitQuery.safeParse(request.query);
    if (!query.success) return reply.code(400).send({ error: "invalid-request" });
    return store.recentAlerts(query.data.limit);
  });

  app.post("/api/alerts/:id/acknowledge", staffOnly, async (request, reply) => {
    const params = AlertParams.safeParse(request.params);
    if (!params.success) return reply.code(400).send({ error: "invalid-request" });
    const alert = await operations.alerts.acknowledge(params.data.id, deps.now());
    return alert ?? reply.code(404).send({ error: "unknown-alert" });
  });

  app.get("/api/commands", staffOnly, async (request, reply) => {
    const query = LimitQuery.safeParse(request.query);
    if (!query.success) return reply.code(400).send({ error: "invalid-request" });
    return store.recentCommands(query.data.limit);
  });

  app.post("/api/devices/:id/commands", staffOnly, async (request, reply) => {
    const params = DeviceParams.safeParse(request.params);
    const body = CommandRequest.safeParse(request.body);
    if (!params.success || !body.success) return reply.code(400).send({ error: "invalid-request" });
    try {
      const record = await operations.issueCommand(params.data.id, body.data, deps.now());
      return reply.code(202).send(record);
    } catch (error) {
      if (error instanceof UnknownDeviceError) {
        return reply.code(404).send({ error: "unknown-device" });
      }
      if (error instanceof InvalidCommandError) {
        return reply.code(422).send({ error: "invalid-command", detail: error.message });
      }
      throw error;
    }
  });

  app.post("/api/conversations", async (request, reply) => {
    const body = ConversationStart.safeParse(request.body);
    if (!body.success) return reply.code(400).send({ error: "invalid-request" });
    const service = deps.conversations?.service;
    if (!service) return reply.code(503).send({ error: "agent-unavailable" });
    try {
      return reply.code(201).send({ id: await service.start(body.data.robotId) });
    } catch (error) {
      if (error instanceof UnknownRobotError) {
        return reply.code(404).send({ error: "unknown-robot" });
      }
      throw error;
    }
  });

  app.post("/api/conversations/:id/messages", async (request, reply) => {
    const params = ConversationParams.safeParse(request.params);
    const body = VisitorMessage.safeParse(request.body);
    if (!params.success || !body.success) return reply.code(400).send({ error: "invalid-request" });
    const service = deps.conversations?.service;
    if (!service) return reply.code(503).send({ error: "agent-unavailable" });
    try {
      return await service.send(params.data.id, body.data.text);
    } catch (error) {
      if (error instanceof UnknownConversationError) {
        return reply.code(404).send({ error: "unknown-conversation" });
      }
      if (error instanceof RateLimitedError) {
        return reply.code(429).send({ error: "agent-busy" });
      }
      throw error;
    }
  });

  const tourFailure = (error: unknown, reply: FastifyReply) => {
    if (error instanceof UnknownConversationError) {
      return reply.code(404).send({ error: "unknown-conversation" });
    }
    if (error instanceof NoTourError) return reply.code(503).send({ error: "tours-unavailable" });
    if (error instanceof TourError) {
      return reply.code(409).send({ error: "tour-conflict", detail: error.message });
    }
    throw error;
  };

  app.post("/api/conversations/:id/tour/:action", async (request, reply) => {
    const params = TourActionParams.safeParse(request.params);
    if (!params.success) return reply.code(400).send({ error: "invalid-request" });
    const service = deps.conversations?.service;
    if (!service) return reply.code(503).send({ error: "agent-unavailable" });
    try {
      return service.tourAction(params.data.id, params.data.action);
    } catch (error) {
      return tourFailure(error, reply);
    }
  });

  app.post("/api/conversations/:id/voice/:state", async (request, reply) => {
    const params = VoiceParams.safeParse(request.params);
    if (!params.success) return reply.code(400).send({ error: "invalid-request" });
    const service = deps.conversations?.service;
    if (!service) return reply.code(503).send({ error: "agent-unavailable" });
    try {
      service.voice(params.data.id, params.data.state);
      return { ok: true };
    } catch (error) {
      return tourFailure(error, reply);
    }
  });

  app.post("/api/vision/recognize", async (request, reply) => {
    const recognizer = deps.recognizer?.() ?? null;
    if (!recognizer) return reply.code(503).send({ error: "vision-loading" });
    const image = request.body;
    const mimeType = request.headers["content-type"] ?? "";
    if (!(image instanceof Buffer) || image.length === 0 || !mimeType.startsWith("image/")) {
      return reply.code(400).send({ error: "invalid-image" });
    }
    const { match, candidates } = await recognizer.recognize(image);
    return {
      match: match ? (describeMatch(venue, match)[0] ?? null) : null,
      candidates: candidates.flatMap((candidate) => describeMatch(venue, candidate)),
    };
  });

  app.post("/api/speech/say", async (request, reply) => {
    const body = SpeakRequest.safeParse(request.body);
    if (!body.success) return reply.code(400).send({ error: "invalid-request" });
    const voice = deps.voice?.() ?? null;
    if (!voice) return reply.code(503).send({ error: "voice-loading" });
    const robot = venue.devices.find((d) => d.kind === "robot" && d.id === body.data.robotId);
    if (robot?.kind !== "robot") return reply.code(404).send({ error: "unknown-robot" });
    const audio = await voice.say(body.data.text, robot.voice);
    return reply
      .header("content-type", "audio/wav")
      .header("cache-control", "no-store")
      .send(audio);
  });

  app.post("/api/speech/transcribe", async (request, reply) => {
    const transcriber = deps.transcriber;
    if (!transcriber) return reply.code(503).send({ error: "speech-unavailable" });
    const audio = request.body;
    const mimeType = request.headers["content-type"] ?? "";
    if (!(audio instanceof Buffer) || audio.length === 0 || !mimeType.startsWith("audio/")) {
      return reply.code(400).send({ error: "invalid-audio" });
    }
    try {
      return { text: await transcriber.transcribe(audio, mimeType) };
    } catch (error) {
      if (error instanceof RateLimitedError) return reply.code(429).send({ error: "speech-busy" });
      throw error;
    }
  });

  app.get("/api/conversations", staffOnly, async (request, reply) => {
    const query = LimitQuery.safeParse(request.query);
    if (!query.success) return reply.code(400).send({ error: "invalid-request" });
    return deps.conversations?.store.conversations(query.data.limit) ?? [];
  });

  app.get("/api/conversations/:id", staffOnly, async (request, reply) => {
    const params = ConversationParams.safeParse(request.params);
    if (!params.success) return reply.code(400).send({ error: "invalid-request" });
    const detail = await deps.conversations?.store.conversation(params.data.id);
    return detail ?? reply.code(404).send({ error: "unknown-conversation" });
  });

  app.get("/api/live", { websocket: true }, async (socket, request) => {
    const staffUntil = auth.expiry(request.headers.cookie) ?? 0;
    const [alerts, commands] = staffUntil
      ? await Promise.all([
          store.recentAlerts(SNAPSHOT_ALERTS),
          store.recentCommands(SNAPSHOT_COMMANDS),
        ])
      : [[], []];
    socket.send(JSON.stringify(operations.snapshot(alerts, commands, deps.tours?.() ?? [])));
    sockets.set(socket, staffUntil);
    socket.on("close", () => sockets.delete(socket));
  });

  return { app, hub };
}
