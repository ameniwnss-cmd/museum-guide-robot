import { randomUUID } from "node:crypto";
import { decode, encode, type MessageOf } from "@museum/protocol";
import mqtt from "mqtt";
import { z } from "zod";
import { parseArgs } from "./args.ts";
import { summarize } from "./summary.ts";

const Env = z.object({
  MQTT_URL: z.string().default("mqtt://localhost:1884"),
  MQTT_USERNAME: z.string().optional(),
  MQTT_PASSWORD: z.string().optional(),
});

const ACK_TIMEOUT_MS = 10_000;

const env = Env.parse(process.env);
let action: ReturnType<typeof parseArgs>;
try {
  action = parseArgs(process.argv.slice(2));
} catch (error) {
  console.error((error as Error).message);
  process.exit(1);
}

const client = await mqtt.connectAsync(env.MQTT_URL, {
  clientId: `device-console-${randomUUID().slice(0, 8)}`,
  username: env.MQTT_USERNAME,
  password: env.MQTT_PASSWORD,
});

const clock = () => new Date().toLocaleTimeString("en-GB", { hour12: false });

if (action.kind === "watch") {
  console.log(`Watching museum/# on ${env.MQTT_URL}`);
  client.on("message", (topic, payload, packet) => {
    const result = decode(topic, payload.toString());
    const retained = packet.retain ? " (retained)" : "";
    if (result.ok) {
      const { kind, deviceId, channel } = result.envelope;
      console.log(
        `${clock()}  ✓ ${`${kind}/${deviceId}`.padEnd(18)} ${channel.padEnd(9)} ${summarize(result.envelope)}${retained}`,
      );
    } else {
      console.log(`${clock()}  ✗ ${topic} ${result.error}${retained}`);
      if (result.detail)
        console.log(`             ${result.detail.replaceAll("\n", "\n             ")}`);
    }
  });
  await client.subscribeAsync("museum/#", { qos: 1 });
}

if (action.kind === "send") {
  const commandId = randomUUID();
  const { device, deviceId } = action;
  let message: ReturnType<typeof encode>;
  try {
    message = encode(device, deviceId, "cmd", {
      ...action.command,
      commandId,
    } as MessageOf<typeof device, "cmd">);
  } catch (error) {
    const reason = error instanceof z.ZodError ? z.prettifyError(error) : (error as Error).message;
    console.error(`Not sent: this is not a valid ${device} command.\n${reason}`);
    await client.endAsync();
    process.exit(1);
  }
  const ackTopic = message.topic.replace(/\/cmd$/, "/ack");

  let accepted = false;
  const finish = (code: number) => void client.endAsync().then(() => process.exit(code));

  const timer = setTimeout(() => {
    if (accepted) {
      console.log(
        `${clock()}  still in progress; watch for the "done" ack, for example with "npm run devices -- watch"`,
      );
      finish(0);
      return;
    }
    console.error(`No ack from ${deviceId} within ${ACK_TIMEOUT_MS / 1000}s. Is it online?`);
    finish(2);
  }, ACK_TIMEOUT_MS);

  client.on("message", (topic, payload) => {
    const result = decode(topic, payload.toString());
    if (!result.ok || result.envelope.channel !== "ack") return;
    if (result.envelope.data.commandId !== commandId) return;
    console.log(`${clock()}  ${deviceId}: ${summarize(result.envelope)}`);
    if (result.envelope.data.status === "accepted") {
      accepted = true;
      return;
    }
    clearTimeout(timer);
    finish(result.envelope.data.status === "done" ? 0 : 1);
  });
  await client.subscribeAsync(ackTopic, { qos: 1 });
  await client.publishAsync(message.topic, message.payload, { qos: 1 });
  console.log(`${clock()}  sent ${message.payload} to ${message.topic}`);
}

if (action.kind === "beacons") {
  const message = encode("robot", action.robotId, "beacons", { ts: Date.now(), rssi: action.rssi });
  await client.publishAsync(message.topic, message.payload, { qos: 0 });
  console.log(`${clock()}  sent ${message.payload} to ${message.topic}`);
  await client.endAsync();
}
