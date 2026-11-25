import { randomUUID } from "node:crypto";
import {
  type CommandRecord,
  type CommandRequest,
  type CommandStatus,
  TERMINAL_COMMAND_STATUSES,
} from "@museum/api-contract";
import { type CommandAck, type DeviceKind, encode, type MessageOf } from "@museum/protocol";
import { z } from "zod";

export interface CommandStore {
  insertCommand(record: CommandRecord): Promise<void>;
  updateCommand(record: CommandRecord): Promise<void>;
}

export interface CommandBookOptions {
  readonly store: CommandStore;
  readonly publish: (topic: string, payload: string) => Promise<void>;
  readonly onChange: (record: CommandRecord) => void;
  readonly ackTimeoutMs?: number;
  readonly completionTimeoutMs?: number;
}

export class InvalidCommandError extends Error {}

export const ACK_TIMEOUT_MS = 15_000;
export const COMPLETION_TIMEOUT_MS = 10 * 60_000;

export class CommandBook {
  private readonly pending = new Map<string, CommandRecord>();
  private readonly options: Required<CommandBookOptions>;

  constructor(options: CommandBookOptions) {
    this.options = {
      ackTimeoutMs: ACK_TIMEOUT_MS,
      completionTimeoutMs: COMPLETION_TIMEOUT_MS,
      ...options,
    };
  }

  async issue(
    device: { id: string; kind: DeviceKind },
    request: CommandRequest,
    nowMs: number,
  ): Promise<CommandRecord> {
    const commandId = randomUUID();
    const { action, ...payload } = request;

    let encoded: ReturnType<typeof encode>;
    try {
      encoded = encode(device.kind, device.id, "cmd", {
        ...request,
        commandId,
      } as MessageOf<typeof device.kind, "cmd">);
    } catch (error) {
      if (error instanceof z.ZodError) throw new InvalidCommandError(z.prettifyError(error));
      throw error;
    }

    const record: CommandRecord = {
      commandId,
      deviceId: device.id,
      action,
      payload,
      status: "sent",
      detail: null,
      issuedMs: nowMs,
      updatedMs: nowMs,
    };
    await this.options.store.insertCommand(record);
    this.pending.set(commandId, record);
    await this.options.publish(encoded.topic, encoded.payload);
    this.options.onChange(record);
    return record;
  }

  async acknowledge(deviceId: string, ack: CommandAck, nowMs: number): Promise<void> {
    const record = this.pending.get(ack.commandId);
    if (!record || record.deviceId !== deviceId) return;
    if (record.status === ack.status) return;
    await this.transition(record, ack.status, ack.detail ?? null, nowMs);
  }

  async sweep(nowMs: number): Promise<void> {
    for (const record of [...this.pending.values()]) {
      const waited = nowMs - record.updatedMs;
      if (record.status === "sent" && waited > this.options.ackTimeoutMs) {
        await this.transition(record, "timeout", "no acknowledgement from the device", nowMs);
      } else if (record.status === "accepted" && waited > this.options.completionTimeoutMs) {
        await this.transition(record, "timeout", "the device never reported completion", nowMs);
      }
    }
  }

  private async transition(
    record: CommandRecord,
    status: CommandStatus,
    detail: string | null,
    nowMs: number,
  ): Promise<void> {
    const next: CommandRecord = { ...record, status, detail, updatedMs: nowMs };
    if (TERMINAL_COMMAND_STATUSES.has(status)) this.pending.delete(record.commandId);
    else this.pending.set(record.commandId, next);
    await this.options.store.updateCommand(next);
    this.options.onChange(next);
  }
}
