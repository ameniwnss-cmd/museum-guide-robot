import { collection } from "@museum/collection";
import { decode, encode } from "@museum/protocol";
import { Floor, museum } from "@museum/venue";
import mqtt from "mqtt";
import { pino } from "pino";
import { Env } from "./config.ts";
import { DeviceConnection } from "./devices/connection.ts";
import { ArtworkTwin, RobotTwin, RoomTwin } from "./devices/twins.ts";
import { WokwiRobot } from "./devices/wokwiRobot.ts";
import { buildSimulatorServer } from "./server.ts";
import { seeded } from "./world/random.ts";
import { World } from "./world/world.ts";

const WORLD_TICK_MS = 100;
const DEVICE_TICK_MS = 250;
const BEACON_INTERVAL_MS = 1000;
const FIRMWARE = "twin-1.0.0";

const env = Env.parse(process.env);
const logger = pino({ level: env.LOG_LEVEL });
const broker = { url: env.MQTT_URL, username: env.MQTT_USERNAME, password: env.MQTT_PASSWORD };
const random = seeded(env.SIM_SEED);

const floor = new Floor(museum);
const paintings = new Map<string, number>();
for (const artwork of collection.artworks) {
  paintings.set(artwork.roomId, (paintings.get(artwork.roomId) ?? 0) + 1);
}
const world = new World({
  floor,
  paintings,
  random,
  speed: env.SIM_SPEED,
  startClockMinutes: env.SIM_START,
  skipClosedHours: env.SIM_SKIP_CLOSED,
});

type Ticker = (seconds: number, nowMs: number) => void;
const tickers: Ticker[] = [];
const connections: { close(): Promise<void> }[] = [];

for (const device of museum.devices) {
  if (device.runtime !== "twin") continue;
  if (device.kind === "robot") {
    const connection = await DeviceConnection.open(broker, "robot", device.id, FIRMWARE);
    const twin = new RobotTwin(connection, world);
    connection.onCommand((commandId, command) => twin.handle(commandId, command, Date.now()));
    world.addRobot({
      id: device.id,
      runtime: "twin",
      position: () => twin.robot.body.position,
      state: () => twin.robot.state,
      target: () => (twin.robot.body.moving ? twin.robot.body.target : null),
    });
    tickers.push((seconds, now) => twin.tick(seconds, now));
    connections.push(connection);
  } else if (device.kind === "artwork") {
    const connection = await DeviceConnection.open(broker, "artwork", device.id, FIRMWARE);
    const twin = new ArtworkTwin(connection, world, device.roomId, random);
    connection.onCommand((commandId, command) => twin.handle(commandId, command, Date.now()));
    tickers.push((seconds, now) => twin.tick(seconds, now));
    connections.push(connection);
  } else {
    const connection = await DeviceConnection.open(broker, "room", device.id, FIRMWARE);
    const twin = new RoomTwin(connection, world, device.roomId, device.doorIds.length > 0, random);
    connection.onCommand((commandId, command) => twin.handle(commandId, command, Date.now()));
    tickers.push((seconds, now) => twin.tick(seconds, now));
    connections.push(connection);
  }
}
logger.info({ twins: connections.length }, "twins online");

const observer = await mqtt.connectAsync(broker.url, {
  clientId: "museum-simulator",
  username: broker.username,
  password: broker.password,
});
const wokwiRobots = new Map<string, WokwiRobot>();
for (const device of museum.devices) {
  if (device.kind !== "robot" || device.runtime !== "wokwi") continue;
  const robot = new WokwiRobot(device.id, floor);
  wokwiRobots.set(device.id, robot);
  world.addRobot(robot);
  await observer.subscribeAsync(
    ["cmd", "telemetry", "status"].map((channel) => `museum/robot/${device.id}/${channel}`),
    { qos: 1 },
  );
}
observer.on("message", (topic, payload) => {
  const result = decode(topic, payload.toString());
  if (!result.ok || result.envelope.kind !== "robot") return;
  const robot = wokwiRobots.get(result.envelope.deviceId);
  if (!robot) return;
  const { envelope } = result;
  if (envelope.channel === "cmd") robot.observeCommand(envelope.data);
  if (envelope.channel === "telemetry") robot.observeTelemetry(envelope.data);
  if (envelope.channel === "status") robot.observeStatus(envelope.data.online);
});

let last = Date.now();
const worldTimer = setInterval(() => {
  const now = Date.now();
  world.step((now - last) / 1000);
  last = now;
}, WORLD_TICK_MS);

let lastDevices = Date.now();
const deviceTimer = setInterval(() => {
  const now = Date.now();
  const seconds = (now - lastDevices) / 1000;
  lastDevices = now;
  for (const tick of tickers) tick(seconds, now);
}, DEVICE_TICK_MS);

const beaconTimer = setInterval(() => {
  for (const robot of wokwiRobots.values()) {
    if (!robot.online) continue;
    const message = encode("robot", robot.id, "beacons", { ts: Date.now(), rssi: robot.beacons() });
    void observer.publishAsync(message.topic, message.payload, { qos: 0 });
  }
}, BEACON_INTERVAL_MS);

const app = await buildSimulatorServer({ world, now: Date.now, logger });
await app.listen({ port: env.SIM_PORT, host: "0.0.0.0" });
logger.info({ speed: env.SIM_SPEED }, "world running");

for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.once(signal, () => {
    clearInterval(worldTimer);
    clearInterval(deviceTimer);
    clearInterval(beaconTimer);
    void Promise.allSettled([
      app.close(),
      observer.endAsync(),
      ...connections.map((c) => c.close()),
    ]).finally(() => process.exit(0));
  });
}
