import {
  type Alert,
  type AlertSeverity,
  type CommandRecord,
  type CommandRequest,
  type DeviceView,
  type LiveMessage,
  roomOf,
  type TourState,
} from "@museum/api-contract";
import { decode, type Envelope, type RobotEvent } from "@museum/protocol";
import type { Venue } from "@museum/venue";
import type { Logger } from "pino";
import { AlertBook, type AlertStore } from "./alerts/book.ts";
import { type Desired, evaluate, eventCondition, keyFor } from "./alerts/rules.ts";
import { CommandBook, type CommandStore } from "./commands/book.ts";
import { HIGH_RISK, type Risk, type RiskMonitor } from "./conservation/monitor.ts";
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
  readonly risk?: RiskMonitor;
}

export type OperationsEvent =
  | LiveMessage
  | { type: "robot-event"; robotId: string; event: RobotEvent };

export const MAX_CLOCK_DRIFT_MS = 5000;

export function withArrivalTime(envelope: Envelope, nowMs: number): Envelope {
  const { ts } = envelope.data as { ts?: number };
  if (ts === undefined || Math.abs(nowMs - ts) <= MAX_CLOCK_DRIFT_MS) return envelope;
  return { ...envelope, data: { ...envelope.data, ts: nowMs } } as Envelope;
}

export class UnknownDeviceError extends Error {}

export class Operations {
  readonly registry: DeviceRegistry;
  readonly alerts: AlertBook;
  readonly commands: CommandBook;
  private readonly deps: OperationsDependencies;
  private readonly rooms: Map<string, Venue["rooms"][number]>;
  private readonly listeners = new Set<(event: OperationsEvent) => void>();
  private rejected = 0;

  constructor(deps: OperationsDependencies) {
    this.deps = deps;
    this.registry = new DeviceRegistry(deps.venue);
    this.rooms = new Map(deps.venue.rooms.map((room) => [room.id, room]));
    this.alerts = new AlertBook(deps.store, (alert) => this.emit({ type: "alert", alert }));
    this.commands = new CommandBook({
      store: deps.store,
      publish: deps.publish,
      onChange: (command) => this.emit({ type: "command", command }),
    });
  }

  subscribe(listener: (event: OperationsEvent) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  private emit(event: OperationsEvent): void {
    if (event.type !== "robot-event") this.deps.broadcast(event);
    for (const listener of this.listeners) listener(event);
  }

  get rejectedMessages(): number {
    return this.rejected;
  }

  async start(nowMs = Date.now()): Promise<void> {
    await this.alerts.load(new Set(this.deps.venue.devices.map((device) => device.id)), nowMs);
  }

  snapshot(alerts: Alert[], commands: CommandRecord[], tours: TourState[] = []): LiveMessage {
    return { type: "snapshot", devices: this.registry.views(), alerts, commands, tours };
  }

  async handleMessage(topic: string, payload: string, retained: boolean, nowMs: number) {
    const result = decode(topic, payload);
    if (!result.ok) {
      this.reject(topic, result.error, result.detail);
      return;
    }
    const envelope = withArrivalTime(result.envelope, nowMs);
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

    let device = this.registry.apply(envelope, nowMs, retained);
    const risk = device ? await this.assess(device) : null;
    if (risk) device = this.registry.setRisk(risk.deviceId, risk.probability) ?? device;
    if (device) await this.publishDevice(device, nowMs, risk);
    if (envelope.kind === "robot" && envelope.channel === "event") {
      this.emit({ type: "robot-event", robotId: envelope.deviceId, event: envelope.data });
    }

    const oneShot = eventCondition(envelope, device ? roomOf(device) : null);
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

  callStaff(
    robotId: string,
    roomId: string | null,
    reason: string,
    severity: AlertSeverity,
    nowMs: number,
  ): Promise<Alert> {
    return this.alerts.raise(
      {
        key: keyFor("staff-call", robotId),
        kind: "staff-call",
        severity,
        deviceId: robotId,
        roomId,
        message: `${robotId} asks for staff: ${reason}`,
      },
      nowMs,
    );
  }

  private async assess(device: DeviceView): Promise<Risk | null> {
    const monitor = this.deps.risk;
    if (!monitor || !device.telemetry) return null;
    if (device.kind === "room") {
      monitor.observeRoom(device.roomId, device.telemetry.visitors);
      return null;
    }
    if (device.kind !== "artwork") return null;
    return monitor.observeArtwork(device.id, device.roomId, device.telemetry);
  }

  private riskAlert(risk: Risk): Desired {
    const key = keyFor("conservation-risk", risk.deviceId);
    const monitor = this.deps.risk;
    if (!monitor?.shouldAlert(risk, this.alerts.isActive(key))) return { key, condition: null };
    const room = this.rooms.get(risk.roomId)?.name ?? risk.roomId;
    return {
      key,
      condition: {
        key,
        kind: "conservation-risk",
        severity: risk.probability >= HIGH_RISK ? "warning" : "info",
        deviceId: risk.deviceId,
        roomId: risk.roomId,
        message: `${room}: ${Math.round(risk.probability * 100)}% chance the climate leaves the safe range within 2 hours`,
      },
    };
  }

  private async publishDevice(
    device: DeviceView,
    nowMs: number,
    risk: Risk | null = null,
  ): Promise<void> {
    this.emit({ type: "device", device });
    const roomId = roomOf(device);
    const room = roomId ? this.rooms.get(roomId) : undefined;
    const desired = evaluate(device, room, this.alerts.isActive);
    await this.alerts.sync(risk ? [...desired, this.riskAlert(risk)] : desired, nowMs);
  }

  private reject(topic: string, reason: string, detail?: string): void {
    this.rejected++;
    this.deps.logger.warn({ topic, reason, detail }, "rejected message");
  }
}
