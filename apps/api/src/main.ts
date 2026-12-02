import { readFile } from "node:fs/promises";
import { constants, setPriority } from "node:os";
import { fileURLToPath } from "node:url";
import type { LiveMessage } from "@museum/api-contract";
import { StaffAuth } from "@museum/api-contract/auth";
import { RiskModel } from "@museum/conservation";
import { museum } from "@museum/venue";
import { type ArtworkRecognizer, imageFile, loadRecognizer } from "@museum/vision";
import { speechChunks } from "@museum/voice/text";
import mqtt from "mqtt";
import { pino } from "pino";
import { GuideAgent } from "./agent/agent.ts";
import { ConversationService, PostgresConversationStore } from "./agent/conversations.ts";
import { writeExpress } from "./agent/express.ts";
import { ChatClient } from "./agent/llm.ts";
import { cachedVoice, galleryVocabulary, type Voice, WhisperTranscriber } from "./agent/speech.ts";
import { type AgentWorld, buildTools } from "./agent/tools.ts";
import { MIN_EXPRESS_WORDS } from "./agent/tour.ts";
import { Env } from "./config.ts";
import { backfill } from "./conservation/backfill.ts";
import { RiskMonitor } from "./conservation/monitor.ts";
import { connect, migrate } from "./db/database.ts";
import { PostgresStore } from "./db/store.ts";
import { cached, type KnowledgeSearch, loadKnowledge } from "./knowledge/search.ts";
import { Operations } from "./operations.ts";
import { buildServer, type LiveHub } from "./server.ts";
import { systemClock, TourDirector } from "./tour/director.ts";
import { StoredVoice } from "./usher/clips.ts";
import { everyLine } from "./usher/lines.ts";
import { Usher } from "./usher/usher.ts";
import { startVoiceProcess } from "./voice/process.ts";
import { VoiceQueue } from "./voice/queue.ts";

const SWEEP_INTERVAL_MS = 1000;
const VOICE_CLIPS = fileURLToPath(new URL("../../../.cache/voice", import.meta.url));

const env = Env.parse(process.env);
try {
  setPriority(constants.priority.PRIORITY_HIGH);
} catch {}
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

const riskModel = await RiskModel.load();
const risk = new RiskMonitor(riskModel);
logger.info(
  { threshold: riskModel.threshold, trees: riskModel.metadata.trees },
  "risk model loaded",
);

let hub: LiveHub | undefined;
const operations = new Operations({
  venue: museum,
  store,
  publish: async (topic, payload) => {
    await broker.publishAsync(topic, payload, { qos: 1 });
  },
  broadcast: (message: LiveMessage) => hub?.broadcast(message),
  logger,
  risk,
});
await operations.start();
logger.info({ scored: await backfill(risk, store, museum, Date.now()) }, "risk history restored");

let knowledge: KnowledgeSearch | null = null;
loadKnowledge(sql, museum)
  .then(({ knowledge: loaded, report }) => {
    knowledge = cached(loaded);
    logger.info(report, "knowledge ready");
  })
  .catch((error: unknown) => logger.error({ err: error }, "knowledge failed to load"));

const model = env.GROQ_API_KEY
  ? new ChatClient({
      baseUrl: env.LLM_BASE_URL,
      apiKey: env.GROQ_API_KEY,
      models: env.LLM_MODELS,
    })
  : null;

let conversationService: ConversationService | null = null;
let voice: Voice | null = null;
let studioInUse = false;
const director = new TourDirector({
  venue: museum,
  clock: systemClock,
  devices: () => operations.registry.views(),
  issueCommand: (robotId, request) => operations.issueCommand(robotId, request, Date.now()),
  prompt: (conversationId, event) => conversationService?.prompt(conversationId, event),
  profileOf: (conversationId) => conversationService?.profileOf(conversationId) ?? null,
  emit: (message) => hub?.broadcast(message),
  record: (conversationId, steps) => conversationService?.record(conversationId, steps),
  onError: (error) => logger.warn({ err: error }, "tour command failed"),
  write: async (conversationId, plan) =>
    model
      ? writeExpress(
          model,
          plan.stops,
          plan.words ?? MIN_EXPRESS_WORDS,
          conversationService?.profileOf(conversationId) ?? null,
        )
      : new Map(),
  remember: (conversationId, stop, text) =>
    conversationService?.rememberPresentation(conversationId, stop.title, text),
  prepareVoice: (robotId, text) => {
    const robot = museum.devices.find((d) => d.id === robotId);
    if (robot?.kind !== "robot" || !studioInUse) return;
    for (const chunk of speechChunks(text)) voice?.say(chunk, robot.voice, false).catch(() => {});
  },
  quietMs: env.TOUR_SILENCE_MS,
  speechScale: env.TOUR_SPEECH_SCALE,
});
operations.subscribe((event) => director.observe(event));

const usherRobot = museum.devices.find((d) => d.kind === "robot" && d.role === "usher");
const usherPost = museum.stations[0];
if (usherRobot && usherPost) {
  const usher = new Usher({
    venue: museum,
    clock: systemClock,
    robotId: usherRobot.id,
    postId: usherPost.id,
    devices: () => operations.registry.views(),
    openAlerts: () => operations.alerts.openAlerts(),
    issueCommand: (deviceId, request) => operations.issueCommand(deviceId, request, Date.now()),
    emit: (message) => hub?.broadcast(message),
    onError: (error) => logger.warn({ err: error }, "usher command failed"),
  });
  operations.subscribe((event) => usher.observe(event));
}

const world: AgentWorld = {
  tours: director,
  venue: museum,
  knowledge: () => knowledge,
  devices: () => operations.registry.views(),
  openAlerts: () => operations.alerts.openAlerts(),
  issueCommand: (deviceId, request) => operations.issueCommand(deviceId, request, Date.now()),
  callStaff: (robotId, roomId, reason, severity) =>
    operations.callStaff(robotId, roomId, reason, severity, Date.now()),
};
const conversationStore = new PostgresConversationStore(sql);
conversationService = model
  ? new ConversationService({
      agent: new GuideAgent({ model, tools: buildTools(museum), world, now: Date.now }),
      store: conversationStore,
      world,
      now: Date.now,
      tours: director,
      onError: (error) => logger.warn({ err: error }, "conversation side effect failed"),
    })
  : null;
logger.info({ models: conversationService ? env.LLM_MODELS : [] }, "agent configured");

startVoiceProcess()
  .then((synthesize) => {
    const live = cachedVoice(new VoiceQueue(synthesize));
    voice = live;
    logger.info("voice ready");
    if (usherRobot?.kind !== "robot") return;
    const stored = new StoredVoice(live, VOICE_CLIPS, usherRobot.voice, everyLine(museum));
    voice = stored;
    stored
      .prepare()
      .then((clips) => logger.info({ clips }, "usher voice clips ready"))
      .catch((error: unknown) => logger.warn({ err: error }, "usher voice clips not stored"));
  })
  .catch((error: unknown) => logger.error({ err: error }, "voice failed to load"));

let recognizer: ArtworkRecognizer | null = null;
loadRecognizer()
  .then((loaded) => {
    recognizer = loaded;
    logger.info({ model: loaded.model }, "vision ready");
  })
  .catch((error: unknown) => logger.error({ err: error }, "vision failed to load"));

const server = await buildServer({
  venue: museum,
  operations,
  store,
  brokerConnected: () => broker.connected,
  knowledge: () => knowledge,
  recognizer: () => recognizer,
  voice: () => {
    const ready = voice;
    return (
      ready && {
        say: (text, name, urgent) => {
          studioInUse = true;
          return ready.say(text, name, urgent);
        },
      }
    );
  },
  artworkImage: (artworkId) => readFile(imageFile(artworkId)).catch(() => null),
  tours: () => director.active(),
  conversations: { service: conversationService, store: conversationStore },
  auth: new StaffAuth({
    user: env.STAFF_USER,
    passwordHash: env.STAFF_PASSWORD_HASH,
    secret: env.AUTH_SECRET,
  }),
  transcriber: env.GROQ_API_KEY
    ? new WhisperTranscriber({
        baseUrl: env.LLM_BASE_URL,
        apiKey: env.GROQ_API_KEY,
        model: env.STT_MODEL,
        vocabulary: galleryVocabulary(museum),
      })
    : null,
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
