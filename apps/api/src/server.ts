import websocket from "@fastify/websocket";
import { CommandRequest, type Health, type LiveMessage } from "@museum/api-contract";
import { Id } from "@museum/protocol";
import type { Venue } from "@museum/venue";
import Fastify, { type FastifyBaseLogger } from "fastify";
import { z } from "zod";
import { InvalidCommandError } from "./commands/book.ts";
import type { PostgresStore } from "./db/store.ts";
import { type Operations, UnknownDeviceError } from "./operations.ts";

export type QueryStore = Pick<
  PostgresStore,
  "history" | "recentAlerts" | "recentCommands" | "healthy"
>;

export interface ServerDependencies {
  readonly venue: Venue;
  readonly operations: Operations;
  readonly store: QueryStore;
  readonly brokerConnected: () => boolean;
  readonly now: () => number;
  readonly logger?: FastifyBaseLogger;
}

export interface LiveHub {
  broadcast(message: LiveMessage): void;
}

const DeviceParams = z.object({ id: Id });
const AlertParams = z.object({ id: z.coerce.number().int().positive() });
const HistoryQuery = z.object({ minutes: z.coerce.number().int().min(1).max(1440).default(60) });
const LimitQuery = z.object({ limit: z.coerce.number().int().min(1).max(500).default(50) });

export const SNAPSHOT_ALERTS = 100;
export const SNAPSHOT_COMMANDS = 50;

export async function buildServer(deps: ServerDependencies) {
  const { operations, store, venue } = deps;
  const app = Fastify(deps.logger ? { loggerInstance: deps.logger } : {});
  await app.register(websocket);
  const sockets = new Set<{ send(data: string): void }>();

  const hub: LiveHub = {
    broadcast(message) {
      const data = JSON.stringify(message);
      for (const socket of sockets) socket.send(data);
    },
  };

  app.get(
    "/api/health",
    async (): Promise<Health> => ({
      status: "ok",
      database: await store.healthy(),
      broker: deps.brokerConnected(),
      rejectedMessages: operations.rejectedMessages,
    }),
  );

  app.get("/api/venue", () => venue);

  app.get("/api/devices", () => operations.registry.views());

  app.get("/api/devices/:id/history", async (request, reply) => {
    const params = DeviceParams.safeParse(request.params);
    const query = HistoryQuery.safeParse(request.query);
    if (!params.success || !query.success)
      return reply.code(400).send({ error: "invalid-request" });
    const device = operations.registry.view(params.data.id);
    if (!device) return reply.code(404).send({ error: "unknown-device" });
    const until = deps.now();
    return store.history(device.kind, device.id, until - query.data.minutes * 60_000, until);
  });

  app.get("/api/alerts", async (request, reply) => {
    const query = LimitQuery.safeParse(request.query);
    if (!query.success) return reply.code(400).send({ error: "invalid-request" });
    return store.recentAlerts(query.data.limit);
  });

  app.post("/api/alerts/:id/acknowledge", async (request, reply) => {
    const params = AlertParams.safeParse(request.params);
    if (!params.success) return reply.code(400).send({ error: "invalid-request" });
    const alert = await operations.alerts.acknowledge(params.data.id, deps.now());
    return alert ?? reply.code(404).send({ error: "unknown-alert" });
  });

  app.get("/api/commands", async (request, reply) => {
    const query = LimitQuery.safeParse(request.query);
    if (!query.success) return reply.code(400).send({ error: "invalid-request" });
    return store.recentCommands(query.data.limit);
  });

  app.post("/api/devices/:id/commands", async (request, reply) => {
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

  app.get("/api/live", { websocket: true }, async (socket) => {
    const [alerts, commands] = await Promise.all([
      store.recentAlerts(SNAPSHOT_ALERTS),
      store.recentCommands(SNAPSHOT_COMMANDS),
    ]);
    socket.send(JSON.stringify(operations.snapshot(alerts, commands)));
    sockets.add(socket);
    socket.on("close", () => sockets.delete(socket));
  });

  return { app, hub };
}
