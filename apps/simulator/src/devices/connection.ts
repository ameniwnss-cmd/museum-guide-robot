import {
  type ChannelOf,
  type CommandAck,
  type DeviceKind,
  decode,
  encode,
  type MessageOf,
} from "@museum/protocol";
import mqtt, { type MqttClient } from "mqtt";

export interface BrokerSettings {
  readonly url: string;
  readonly username?: string | undefined;
  readonly password?: string | undefined;
}

export type AckStatus = CommandAck["status"];

export interface DeviceSink<K extends DeviceKind> {
  publish<C extends ChannelOf<K>>(channel: C, data: MessageOf<K, C>, retained?: boolean): void;
  ack(commandId: string, status: AckStatus, detail?: string): void;
}

type CommandOf<K extends DeviceKind> = MessageOf<K, Extract<"cmd", ChannelOf<K>>>;

export type CommandHandler<K extends DeviceKind> = (
  commandId: string,
  command: CommandOf<K>,
) => void;

const REMEMBERED_COMMANDS = 32;
const OFFLINE = JSON.stringify({ online: false });

export class DeviceConnection<K extends DeviceKind> implements DeviceSink<K> {
  private readonly client: MqttClient;
  private readonly kind: K;
  private readonly id: string;
  private readonly seen = new Map<string, AckStatus | null>();
  private handler: CommandHandler<K> | undefined;

  private constructor(client: MqttClient, kind: K, id: string) {
    this.client = client;
    this.kind = kind;
    this.id = id;
  }

  static async open<K extends DeviceKind>(
    broker: BrokerSettings,
    kind: K,
    id: string,
    firmware: string,
  ): Promise<DeviceConnection<K>> {
    const statusTopic = `museum/${kind}/${id}/status`;
    const client = await mqtt.connectAsync(broker.url, {
      clientId: `twin-${id}`,
      username: broker.username,
      password: broker.password,
      clean: true,
      will: { topic: statusTopic, payload: Buffer.from(OFFLINE), qos: 1, retain: true },
    });
    const connection = new DeviceConnection(client, kind, id);
    const announce = () => {
      connection.publish(
        "status" as ChannelOf<K>,
        { online: true, firmware, ts: Date.now() } as never,
        true,
      );
      void client.subscribeAsync(`museum/${kind}/${id}/cmd`, { qos: 1 });
    };
    client.on("connect", announce);
    client.on("message", (topic, payload) => connection.receive(topic, payload.toString()));
    announce();
    return connection;
  }

  onCommand(handler: CommandHandler<K>): void {
    this.handler = handler;
  }

  publish<C extends ChannelOf<K>>(channel: C, data: MessageOf<K, C>, retained = false): void {
    const message = encode(this.kind, this.id, channel, data);
    void this.client.publishAsync(message.topic, message.payload, {
      qos: channel === "telemetry" ? 0 : 1,
      retain: retained,
    });
  }

  ack(commandId: string, status: AckStatus, detail?: string): void {
    if (this.seen.has(commandId)) this.seen.set(commandId, status);
    const data =
      detail === undefined
        ? { commandId, status, ts: Date.now() }
        : { commandId, status, detail, ts: Date.now() };
    this.publish("ack" as ChannelOf<K>, data as MessageOf<K, ChannelOf<K>>);
  }

  async close(): Promise<void> {
    await this.client.publishAsync(`museum/${this.kind}/${this.id}/status`, OFFLINE, {
      qos: 1,
      retain: true,
    });
    await this.client.endAsync();
  }

  async release(): Promise<void> {
    await this.client.endAsync();
  }

  private receive(topic: string, payload: string): void {
    const result = decode(topic, payload);
    if (!result.ok || result.envelope.channel !== "cmd") return;
    const command = result.envelope.data as CommandOf<K>;
    const commandId = (command as { commandId: string }).commandId;

    if (this.seen.has(commandId)) {
      const status = this.seen.get(commandId);
      if (status) this.ack(commandId, status, "duplicate");
      return;
    }
    this.seen.set(commandId, null);
    while (this.seen.size > REMEMBERED_COMMANDS) {
      const oldest = this.seen.keys().next();
      if (oldest.done) break;
      this.seen.delete(oldest.value);
    }
    this.handler?.(commandId, command);
  }
}
