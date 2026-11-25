import type { LiveMessage } from "@museum/api-contract";
import { museum } from "@museum/venue";
import mqtt from "mqtt";
import { pino } from "pino";
import { Env } from "./config.ts";
import { connect, migrate } from "./db/database.ts";
import { PostgresStore } from "./db/store.ts";
import { Operations } from "./operations.ts";
import { buildServer, type LiveHub } from "./server.ts";

const SWEEP_INTERVAL_MS = 1000;

const env = Env.parse(process.env);
const logger = pino({ level: env.LOG_LEVEL });

const sql = connect(env.DATABASE_URL);
const applied = await migrate(sql);
const store = new PostgresStore(sql, logger);
await store.registerDevices(museum);
logger.info({ applied, devices: museum.devices.length }, "database ready");

const broker = await mqtt.connectAsync(env.MQTT_URL, {
  clientId: `museum-api-${process.pid}`,
  username: env.MQTT_USERNAME,
  password: env.MQTT_PASSWORD,
  clean: true,
});
logger.info({ url: env.MQTT_URL }, "broker connected");

let hub: LiveHub | undefined;
const operations = new Operations({
  venue: museum,
  store,
  publish: async (topic, payload) => {
    await broker.publishAsync(topic, payload, { qos: 1 });
  },
  broadcast: (message: LiveMessage) => hub?.broadcast(message),
  logger,
});
await operations.start();

const server = await buildServer({
  venue: museum,
  operations,
  store,
  brokerConnected: () => broker.connected,
  now: Date.now,
  logger,
});
hub = server.hub;

let inbox = Promise.resolve();
const enqueue = (work: () => Promise<void>, context: object) => {
  inbox = inbox
    .then(work)
    .catch((error: unknown) => logger.error({ err: error, ...context }, "processing failed"));
};

broker.on("message", (topic, payload, packet) => {
  enqueue(() => operations.handleMessage(topic, payload.toString(), packet.retain, Date.now()), {
    topic,
  });
});
await broker.subscribeAsync(
  ["museum/+/+/telemetry", "museum/+/+/event", "museum/+/+/status", "museum/+/+/ack"],
  { qos: 1 },
);

const sweeper = setInterval(
  () => enqueue(() => operations.sweep(Date.now()), {}),
  SWEEP_INTERVAL_MS,
);

await server.app.listen({ port: env.API_PORT, host: "0.0.0.0" });

for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.once(signal, () => {
    clearInterval(sweeper);
    void Promise.allSettled([server.app.close(), store.flush(), broker.endAsync()])
      .then(() => sql.end())
      .finally(() => process.exit(0));
  });
}
