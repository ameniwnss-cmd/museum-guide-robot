import type { Alert, CommandRecord, HistoryPoint } from "@museum/api-contract";
import type { Envelope } from "@museum/protocol";
import type { AlertStore } from "../alerts/book.ts";
import type { Condition } from "../alerts/rules.ts";
import type { CommandStore } from "../commands/book.ts";
import type { TelemetrySink } from "../operations.ts";
import type { QueryStore } from "../server.ts";

export class MemoryStore implements AlertStore, CommandStore, TelemetrySink, QueryStore {
  readonly alerts: (Alert & { key: string })[] = [];
  readonly commands = new Map<string, CommandRecord>();
  readonly telemetry: Envelope[] = [];
  readonly events: Envelope[] = [];

  async insertAlert(condition: Condition, raisedMs: number, resolvedMs: number | null) {
    const { key, kind, severity, deviceId, roomId, message } = condition;
    const alert = {
      id: this.alerts.length + 1,
      key,
      kind,
      severity,
      deviceId,
      roomId,
      message,
      raisedMs,
      resolvedMs,
      acknowledgedMs: null,
    };
    this.alerts.push(alert);
    return this.strip(alert);
  }

  async resolveAlert(id: number, resolvedMs: number) {
    const alert = this.find(id);
    if (!alert) throw new Error(`no alert ${id}`);
    alert.resolvedMs = resolvedMs;
    return this.strip(alert);
  }

  async acknowledgeAlert(id: number, acknowledgedMs: number) {
    const alert = this.find(id);
    if (!alert) return null;
    alert.acknowledgedMs ??= acknowledgedMs;
    return this.strip(alert);
  }

  async openAlerts() {
    return this.alerts.filter((a) => a.resolvedMs === null).map((a) => ({ ...a }));
  }

  async insertCommand(record: CommandRecord) {
    this.commands.set(record.commandId, record);
  }

  async updateCommand(record: CommandRecord) {
    this.commands.set(record.commandId, record);
  }

  addTelemetry(envelope: Envelope) {
    this.telemetry.push(envelope);
  }

  async addEvent(envelope: Envelope) {
    this.events.push(envelope);
  }

  async history(): Promise<HistoryPoint[]> {
    return [];
  }

  async recentAlerts(limit: number) {
    return [...this.alerts]
      .reverse()
      .slice(0, limit)
      .map((a) => this.strip(a));
  }

  async recentCommands(limit: number) {
    return [...this.commands.values()].reverse().slice(0, limit);
  }

  async healthy() {
    return true;
  }

  private find(id: number) {
    return this.alerts.find((a) => a.id === id);
  }

  private strip({ key: _, ...alert }: Alert & { key: string }): Alert {
    return { ...alert };
  }
}
