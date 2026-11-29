import { decode, encode } from "@museum/protocol";
import { Floor, museum, type Point } from "@museum/venue";
import mqtt from "mqtt";
import { pino } from "pino";
import { Env } from "./config.ts";
import { DeviceConnection } from "./devices/connection.ts";
import { SwappableRobot } from "./devices/swappableRobot.ts";
import { ArtworkTwin, RobotTwin, RoomTwin } from "./devices/twins.ts";
import { WokwiRobot } from "./devices/wokwiRobot.ts";
import { buildSimulatorServer } from "./server.ts";
import { seeded } from "./world/random.ts";
import { World } from "./world/world.ts";

const WORLD_TICK_MS = 100;
const DEVICE_TICK_MS = 250;
const BEACON_INTERVAL_MS = 1000;
const FIRMWARE = "twin-1.0.0";
const RETAINED_WAIT_MS = 2000;

const env = Env.parse(process.env);
const logger = pino({ level: env.LOG_LEVEL });
const broker = { url: env.MQTT_URL, username: env.MQTT_USERNAME, password: env.MQTT_PASSWORD };
const random = seeded(env.SIM_SEED);

const floor = new Floor(museum);
const simulated = (device: (typeof museum.devices)[number]) =>
  device.runtime === "twin" || env.SIM_TWIN_WOKWI;
const usher = museum.devices.find((d) => d.kind === "robot" && d.role === "usher");
const post = museum.stations[0];
const world = new World({
  floor,
  random,
  speed: env.SIM_SPEED,
  startClockMinutes: env.SIM_START,
  skipClosedHours: env.SIM_SKIP_CLOSED,
  usher: usher && post ? { robotId: usher.id, post: floor.place(post.id) } : undefined,
  touchable: museum.devices.flatMap((d) =>
    d.kind === "artwork" && simulated(d) ? [d.exhibitId] : [],
  ),
});

const observer = await mqtt.connectAsync(broker.url, {
  clientId: "museum-simulator",
  username: broker.username,
  password: broker.password,
});
const wokwiRobots = new Map<string, WokwiRobot>();
const swappable = new Map<string, SwappableRobot>();
observer.on("message", (topic, payload) => {
  const result = decode(topic, payload.toString());
  if (!result.ok || result.envelope.kind !== "robot") return;
  const { envelope } = result;
  const robot = swappable.get(envelope.deviceId) ?? wokwiRobots.get(envelope.deviceId);
  if (!robot) return;
  if (envelope.channel === "cmd") robot.observeCommand(envelope.data);
  if (envelope.channel === "telemetry") robot.observeTelemetry(envelope.data);
  if (envelope.channel === "status") {
    void robot.observeStatus(envelope.data.online, envelope.data.firmware);
  }
});
const listenTo = (robotId: string) =>
  observer.subscribeAsync(
    ["cmd", "telemetry", "status"].map((channel) => `museum/robot/${robotId}/${channel}`),
    { qos: 1 },
  );
const swappableIds = new Set(env.SIM_SWAPPABLE.split(",").map((id) => id.trim()));

async function openTwin(id: string) {
  const connection = await DeviceConnection.open(broker, "robot", id, FIRMWARE);
  const twin = new RobotTwin(connection, world, env.SIM_ROBOT_SPEED);
  connection.onCommand((commandId, command) => twin.handle(commandId, command, Date.now()));
  return { twin, release: () => connection.release(), close: () => connection.close() };
}

const parkAtHome = (robotId: string, body: { position: Point }) => {
  if (usher && post && robotId === usher.id) body.position = floor.place(post.id);
};

type Ticker = (seconds: number, nowMs: number) => void;
const tickers: Ticker[] = [];
const connections: { close(): Promise<void> }[] = [];

for (const device of museum.devices) {
  if (!simulated(device)) continue;
  if (device.kind === "robot" && swappableIds.has(device.id)) {
    const robot = new SwappableRobot({
      id: device.id,
      floor,
      speedup: env.SIM_WOKWI_SPEEDUP,
      openTwin: () => openTwin(device.id),
      onSwitch: (runtime) => logger.info({ robot: device.id, runtime }, "robot switched"),
      onError: (error) => logger.error({ err: error, robot: device.id }, "switch failed"),
    });
    swappable.set(device.id, robot);
    world.addRobot(robot);
    await listenTo(device.id);
    await new Promise((resolve) => setTimeout(resolve, RETAINED_WAIT_MS));
    await robot.start();
    tickers.push((seconds, now) => robot.tick(seconds, now));
    connections.push(robot);
  } else if (device.kind === "robot") {
    const connection = await DeviceConnection.open(broker, "robot", device.id, FIRMWARE);
    const twin = new RobotTwin(connection, world, env.SIM_ROBOT_SPEED);
    parkAtHome(device.id, twin.robot.body);
    connection.onCommand((commandId, command) => twin.handle(commandId, command, Date.now()));
    world.addRobot({
      id: device.id,
      runtime: "twin",
      position: () => twin.robot.body.position,
      next: () => twin.robot.body.path[0] ?? null,
      state: () => twin.robot.state,
      target: () => (twin.robot.body.moving ? twin.robot.body.target : null),
    });
    tickers.push((seconds, now) => twin.tick(seconds, now));
    connections.push(connection);
  } else if (device.kind === "artwork") {
    const connection = await DeviceConnection.open(broker, "artwork", device.id, FIRMWARE);
    const twin = new ArtworkTwin(connection, world, device, random);
    connection.onCommand((commandId, command) => twin.handle(commandId, command, Date.now()));
    tickers.push((seconds, now) => twin.tick(seconds, now));
    connections.push(connection);
  } else {
    const connection = await DeviceConnection.open(broker, "room", device.id, FIRMWARE);
    const twin = new RoomTwin(
      connection,
      world,
      device.roomId,
      device.doorIds.length > 0,
      random,
      device.runtime === "twin",
    );
    connection.onCommand((commandId, command) => twin.handle(commandId, command, Date.now()));
    tickers.push((seconds, now) => twin.tick(seconds, now));
    connections.push(connection);
  }
}
logger.info({ twins: connections.length }, "twins online");

for (const device of museum.devices) {
  if (device.kind !== "robot" || simulated(device)) continue;
  const robot = new WokwiRobot(device.id, floor, env.SIM_WOKWI_SPEEDUP);
  parkAtHome(device.id, robot.body);
  wokwiRobots.set(device.id, robot);
  world.addRobot(robot);
  await listenTo(device.id);
}

let last = Date.now();
const worldTimer = setInterval(() => {
  const now = Date.now();
  const seconds = (now - last) / 1000;
  for (const robot of wokwiRobots.values()) robot.glide(seconds);
  for (const robot of swappable.values()) robot.glide(seconds);
  world.step(seconds);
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
  const boards = [...swappable.values()].flatMap((r) => (r.hardware ? [r.hardware] : []));
  for (const robot of [...wokwiRobots.values(), ...boards]) {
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
