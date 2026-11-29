import type { Alert } from "@museum/api-contract";
import type { Condition, Desired } from "./rules.ts";

export interface AlertStore {
  insertAlert(condition: Condition, raisedMs: number, resolvedMs: number | null): Promise<Alert>;
  resolveAlert(id: number, resolvedMs: number): Promise<Alert>;
  acknowledgeAlert(id: number, acknowledgedMs: number): Promise<Alert | null>;
  openAlerts(): Promise<(Alert & { key: string })[]>;
}

export class AlertBook {
  private readonly active = new Map<string, Alert>();
  private readonly store: AlertStore;
  private readonly onChange: (alert: Alert) => void;

  constructor(store: AlertStore, onChange: (alert: Alert) => void) {
    this.store = store;
    this.onChange = onChange;
  }

  async load(devices: ReadonlySet<string>, nowMs: number): Promise<void> {
    for (const { key, ...alert } of await this.store.openAlerts()) {
      if (devices.has(alert.deviceId)) this.active.set(key, alert);
      else this.onChange(await this.store.resolveAlert(alert.id, nowMs));
    }
  }

  isActive = (key: string): boolean => this.active.has(key);

  openAlerts(): Alert[] {
    return [...this.active.values()];
  }

  async sync(desired: readonly Desired[], nowMs: number): Promise<void> {
    for (const { key, condition } of desired) {
      const current = this.active.get(key);
      if (condition && current?.severity === condition.severity) continue;
      if (current) {
        this.active.delete(key);
        this.onChange(await this.store.resolveAlert(current.id, nowMs));
      }
      if (condition) {
        const alert = await this.store.insertAlert(condition, nowMs, null);
        this.active.set(key, alert);
        this.onChange(alert);
      }
    }
  }

  async once(condition: Condition, nowMs: number): Promise<void> {
    this.onChange(await this.store.insertAlert(condition, nowMs, nowMs));
  }

  async raise(condition: Condition, nowMs: number): Promise<Alert> {
    const current = this.active.get(condition.key);
    if (current) return current;
    const alert = await this.store.insertAlert(condition, nowMs, null);
    this.active.set(condition.key, alert);
    this.onChange(alert);
    return alert;
  }

  async acknowledge(id: number, nowMs: number): Promise<Alert | null> {
    let alert = await this.store.acknowledgeAlert(id, nowMs);
    if (!alert) return null;
    for (const [key, open] of this.active) {
      if (open.id !== id) continue;
      if (alert.kind === "staff-call") {
        this.active.delete(key);
        alert = await this.store.resolveAlert(id, nowMs);
      } else {
        this.active.set(key, alert);
      }
    }
    this.onChange(alert);
    return alert;
  }
}
