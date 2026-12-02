import websocket from "@fastify/websocket";
import { FaultRequest } from "@museum/api-contract";
import { StaffAuth } from "@museum/api-contract/auth";
import Fastify, { type FastifyBaseLogger } from "fastify";
import { z } from "zod";
import type { World } from "./world/world.ts";

export const LIVE_INTERVAL_MS = 250;

const FaultParams = z.object({ id: z.coerce.number().int().positive() });

export interface SimulatorServerDependencies {
  readonly world: World;
  readonly now: () => number;
  readonly logger?: FastifyBaseLogger;
  readonly auth?: StaffAuth;
}

export async function buildSimulatorServer({
  world,
  now,
  logger,
  auth = new StaffAuth(),
}: SimulatorServerDependencies) {
  const app = Fastify(logger ? { loggerInstance: logger } : {});
  await app.register(websocket);
  const sockets = new Set<{ send(data: string): void }>();

  const timer = setInterval(() => {
    if (sockets.size === 0) return;
    const data = JSON.stringify(world.snapshot(now()));
    for (const socket of sockets) socket.send(data);
  }, LIVE_INTERVAL_MS);
  app.addHook("onClose", async () => clearInterval(timer));

  app.addHook("preHandler", async (request, reply) => {
    if (request.method !== "GET" && !auth.isStaff(request.headers.cookie)) {
      return reply.code(401).send({ error: "staff-only" });
    }
  });

  app.get("/world", () => world.snapshot(now()));

  app.post("/world/faults", async (request, reply) => {
    const body = FaultRequest.safeParse(request.body);
    if (!body.success) return reply.code(400).send({ error: "invalid-request" });
    if (!world.floor.venue.rooms.some((room) => room.id === body.data.roomId)) {
      return reply.code(404).send({ error: "unknown-room" });
    }
    const fault = world.addFault(body.data, now());
    return fault ? reply.code(201).send(fault) : reply.code(202).send({ applied: body.data.kind });
  });

  app.post("/world/visitors/reset", async (_request, reply) => {
    world.resetVisitors();
    return reply.code(204).send();
  });

  app.delete("/world/faults/:id", async (request, reply) => {
    const params = FaultParams.safeParse(request.params);
    if (!params.success) return reply.code(400).send({ error: "invalid-request" });
    return world.removeFault(params.data.id)
      ? reply.code(204).send()
      : reply.code(404).send({ error: "unknown-fault" });
  });

  app.get("/world/live", { websocket: true }, (socket) => {
    socket.send(JSON.stringify(world.snapshot(now())));
    sockets.add(socket);
    socket.on("close", () => sockets.delete(socket));
  });

  return app;
}
