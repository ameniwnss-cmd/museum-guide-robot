import type {
  Alert,
  CommandRecord,
  CommandRequest,
  DeviceView,
  LiveMessage,
} from "@museum/api-contract";
import { decode, type Envelope } from "@museum/protocol";
import type { Venue } from "@museum/venue";
import type { Logger } from "pino";
import { AlertBook, type AlertStore } from "./alerts/book.ts";
import { evaluate, eventCondition } from "./alerts/rules.ts";
import { CommandBook, type CommandStore } from "./commands/book.ts";
import { DeviceRegistry } from "./state/registry.ts";

export interface TelemetrySink {
  addTelemetry(envelope: Envelope): void;
  addEvent(envelope: Envelope): Promise<void>;
}

export interface OperationsDependencies {
  readonly venue: Venue;
  readonly store: AlertStore & CommandStore & TelemetrySink;
  readonly publish: (topic: string, payload: string) => Promise<void>;
  readonly broadcast: (message: LiveMessage) => void;
  readonly logger: Pick<Logger, "info" | "warn">;
}

export class UnknownDeviceError extends Error {}

export class Operations {
  readonly registry: DeviceRegistry;
  readonly alerts: AlertBook;
  readonly commands: CommandBook;
  private readonly deps: OperationsDependencies;
  private readonly rooms: Map<string, Venue["rooms"][number]>;
  private rejected = 0;

  constructor(deps: OperationsDependencies) {
    this.deps = deps;
    this.registry = new DeviceRegistry(deps.venue);
    this.rooms = new Map(deps.venue.rooms.map((room) => [room.id, room]));
    this.alerts = new AlertBook(deps.store, (alert) => deps.broadcast({ type: "alert", alert }));
    this.commands = new CommandBook({
      store: deps.store,
      publish: deps.publish,
      onChange: (command) => deps.broadcast({ type: "command", command }),
    });
  }

  get rejectedMessages(): number {
    return this.rejected;
  }

  async start(): Promise<void> {
    await this.alerts.load();
  }

  snapshot(alerts: Alert[], commands: CommandRecord[]): LiveMessage {
    return { type: "snapshot", devices: this.registry.views(), alerts, commands };
  }

  async handleMessage(topic: string, payload: string, retained: boolean, nowMs: number) {
    const result = decode(topic, payload);
    if (!result.ok) {
      this.reject(topic, result.error, result.detail);
      return;
    }
    const envelope = result.envelope;
    const known = this.registry.view(envelope.deviceId);
    if (!known || known.kind !== envelope.kind) {
      this.reject(topic, "unknown-device");
      return;
    }

    if (envelope.channel === "telemetry") this.deps.store.addTelemetry(envelope);
    if (envelope.channel === "event") await this.deps.store.addEvent(envelope);
    if (envelope.channel === "ack") {
      await this.commands.acknowledge(envelope.deviceId, envelope.data, nowMs);
    }

    const device = this.registry.apply(envelope, nowMs, retained);
    if (device) await this.publishDevice(device, nowMs);

    const oneShot = eventCondition(envelope, device?.roomId ?? null);
    if (oneShot) await this.alerts.once(oneShot, nowMs);
  }

  async sweep(nowMs: number): Promise<void> {
    for (const device of this.registry.sweep(nowMs)) await this.publishDevice(device, nowMs);
    await this.commands.sweep(nowMs);
  }

  async issueCommand(
    deviceId: string,
    request: CommandRequest,
    nowMs: number,
  ): Promise<CommandRecord> {
    const device = this.registry.view(deviceId);
    if (!device) throw new UnknownDeviceError(deviceId);
    return this.commands.issue(device, request, nowMs);
  }

  private async publishDevice(device: DeviceView, nowMs: number): Promise<void> {
    this.deps.broadcast({ type: "device", device });
    const room = device.roomId ? this.rooms.get(device.roomId) : undefined;
    await this.alerts.sync(evaluate(device, room, this.alerts.isActive), nowMs);
  }

  private reject(topic: string, reason: string, detail?: string): void {
    this.rejected++;
    this.deps.logger.warn({ topic, reason, detail }, "rejected message");
  }
}
