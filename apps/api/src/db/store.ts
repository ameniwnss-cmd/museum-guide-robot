import type { Alert, CommandRecord, HistoryPoint } from "@museum/api-contract";
import type { DeviceKind, Envelope } from "@museum/protocol";
import type { Venue } from "@museum/venue";
import type { Logger } from "pino";
import type { AlertStore } from "../alerts/book.ts";
import type { Condition } from "../alerts/rules.ts";
import type { CommandStore } from "../commands/book.ts";
import type { Sql } from "./database.ts";

type Row = Record<string, string | number | boolean | Date | null>;

const TABLES = {
  robot: "robot_telemetry",
  artwork: "artwork_telemetry",
  room: "room_telemetry",
} as const satisfies Record<DeviceKind, string>;

const HISTORY_COLUMNS = {
  robot: ["battery_pct", "obstacle_cm"],
  artwork: ["temperature_c", "humidity_pct", "lux", "vibration_g"],
  room: ["visitors"],
} as const satisfies Record<DeviceKind, readonly string[]>;

const camel = (column: string) => column.replace(/_([a-z])/g, (_, c: string) => c.toUpperCase());

export const MAX_HISTORY_POINTS = 300;

function telemetryRow(envelope: Envelope): Row | null {
  if (envelope.channel !== "telemetry") return null;
  const base = { time: new Date(envelope.data.ts), device_id: envelope.deviceId };
  switch (envelope.kind) {
    case "robot": {
      const d = envelope.data;
      return {
        ...base,
        seq: d.seq,
        state: d.state,
        battery_pct: d.batteryPct,
        obstacle_cm: d.obstacleCm,
        room_id: d.roomId,
        left_steps: d.odometry.leftSteps,
        right_steps: d.odometry.rightSteps,
      };
    }
    case "artwork": {
      const d = envelope.data;
      return {
        ...base,
        seq: d.seq,
        temperature_c: d.temperatureC,
        humidity_pct: d.humidityPct,
        lux: d.lux,
        vibration_g: d.vibrationG,
      };
    }
    case "room": {
      const d = envelope.data;
      return {
        ...base,
        seq: d.seq,
        visitors: d.visitors,
        entries: d.entries,
        exits: d.exits,
        motion: d.motion,
        door_open: d.doorOpen,
      };
    }
  }
}

interface AlertRow {
  id: number;
  key: string;
  kind: Alert["kind"];
  severity: Alert["severity"];
  device_id: string;
  room_id: string | null;
  message: string;
  raised_at: Date;
  resolved_at: Date | null;
  acknowledged_at: Date | null;
}

const alertFromRow = (row: AlertRow): Alert & { key: string } => ({
  id: row.id,
  key: row.key,
  kind: row.kind,
  severity: row.severity,
  deviceId: row.device_id,
  roomId: row.room_id,
  message: row.message,
  raisedMs: row.raised_at.getTime(),
  resolvedMs: row.resolved_at?.getTime() ?? null,
  acknowledgedMs: row.acknowledged_at?.getTime() ?? null,
});

const withoutKey = ({ key: _, ...alert }: Alert & { key: string }): Alert => alert;

interface CommandRow {
  command_id: string;
  device_id: string;
  action: string;
  payload: Record<string, unknown>;
  status: CommandRecord["status"];
  detail: string | null;
  issued_at: Date;
  updated_at: Date;
}

const commandFromRow = (row: CommandRow): CommandRecord => ({
  commandId: row.command_id,
  deviceId: row.device_id,
  action: row.action,
  payload: row.payload,
  status: row.status,
  detail: row.detail,
  issuedMs: row.issued_at.getTime(),
  updatedMs: row.updated_at.getTime(),
});

export interface StoreOptions {
  readonly flushIntervalMs: number;
  readonly maxBatch: number;
}

const DEFAULTS: StoreOptions = { flushIntervalMs: 250, maxBatch: 500 };

export class PostgresStore implements AlertStore, CommandStore {
  private readonly sql: Sql;
  private readonly logger: Logger;
  private readonly options: StoreOptions;
  private buffers = new Map<DeviceKind, Row[]>();
  private timer: NodeJS.Timeout | undefined;
  private flushing: Promise<void> = Promise.resolve();

  constructor(sql: Sql, logger: Logger, options: Partial<StoreOptions> = {}) {
    this.sql = sql;
    this.logger = logger;
    this.options = { ...DEFAULTS, ...options };
  }

  async registerDevices(venue: Venue): Promise<void> {
    const rows = venue.devices.map((device) => ({
      id: device.id,
      kind: device.kind,
      runtime: device.runtime,
      room_id: device.kind === "robot" ? null : device.roomId,
    }));
    await this.sql`
      INSERT INTO devices ${this.sql(rows)}
      ON CONFLICT (id) DO UPDATE SET
        kind = EXCLUDED.kind, runtime = EXCLUDED.runtime, room_id = EXCLUDED.room_id
    `;
  }

  addTelemetry(envelope: Envelope): void {
    const row = telemetryRow(envelope);
    if (!row) return;
    const buffer = this.buffers.get(envelope.kind) ?? [];
    buffer.push(row);
    this.buffers.set(envelope.kind, buffer);
    const size = [...this.buffers.values()].reduce((sum, rows) => sum + rows.length, 0);
    if (size >= this.options.maxBatch) void this.flush();
    else this.timer ??= setTimeout(() => void this.flush(), this.options.flushIntervalMs);
  }

  flush(): Promise<void> {
    clearTimeout(this.timer);
    this.timer = undefined;
    const batches = this.buffers;
    this.buffers = new Map();
    if (batches.size === 0) return this.flushing;

    this.flushing = this.flushing.then(async () => {
      for (const [kind, rows] of batches) {
        try {
          await this.sql`
            INSERT INTO ${this.sql(TABLES[kind])} ${this.sql(rows)}
            ON CONFLICT (device_id, time) DO NOTHING
          `;
        } catch (error) {
          this.logger.error({ err: error, kind, rows: rows.length }, "telemetry batch failed");
        }
      }
    });
    return this.flushing;
  }

  async addEvent(envelope: Envelope): Promise<void> {
    if (envelope.channel !== "event") return;
    const { type, ts, ...payload } = envelope.data;
    await this.sql`
      INSERT INTO device_events (time, device_id, type, payload)
      VALUES (${new Date(ts)}, ${envelope.deviceId}, ${type}, ${this.sql.json(payload)})
    `;
  }

  async history(
    kind: DeviceKind,
    deviceId: string,
    fromMs: number,
    toMs: number,
  ): Promise<HistoryPoint[]> {
    const columns = HISTORY_COLUMNS[kind];
    const bucketSeconds = Math.max(1, Math.ceil((toMs - fromMs) / 1000 / MAX_HISTORY_POINTS));
    const averages = columns.map((c) => `avg(${c})::float8 AS ${c}`).join(", ");
    const rows = await this.sql.unsafe<Record<string, number | Date | null>[]>(
      `SELECT date_bin(make_interval(secs => $1), time, 'epoch') AS bucket, ${averages}
       FROM ${TABLES[kind]}
       WHERE device_id = $2 AND time BETWEEN $3 AND $4
       GROUP BY bucket ORDER BY bucket`,
      [bucketSeconds, deviceId, new Date(fromMs), new Date(toMs)],
    );
    return rows.map((row) => ({
      ts: (row.bucket as Date).getTime(),
      values: Object.fromEntries(columns.map((c) => [camel(c), row[c] as number | null])),
    }));
  }

  async insertCommand(record: CommandRecord): Promise<void> {
    await this.sql`
      INSERT INTO commands (command_id, device_id, action, payload, status, detail, issued_at, updated_at)
      VALUES (${record.commandId}, ${record.deviceId}, ${record.action}, ${this.sql.json(record.payload as never)},
              ${record.status}, ${record.detail}, ${new Date(record.issuedMs)}, ${new Date(record.updatedMs)})
    `;
  }

  async insertAlert(
    condition: Condition,
    raisedMs: number,
    resolvedMs: number | null,
  ): Promise<Alert> {
    const [row] = await this.sql<AlertRow[]>`
      INSERT INTO alerts (key, kind, severity, device_id, room_id, message, raised_at, resolved_at)
      VALUES (${condition.key}, ${condition.kind}, ${condition.severity}, ${condition.deviceId},
              ${condition.roomId}, ${condition.message}, ${new Date(raisedMs)},
              ${resolvedMs === null ? null : new Date(resolvedMs)})
      RETURNING *
    `;
    return withoutKey(alertFromRow(row as AlertRow));
  }

  async updateCommand(record: CommandRecord): Promise<void> {
    await this.sql`
      UPDATE commands SET status = ${record.status}, detail = ${record.detail},
        updated_at = ${new Date(record.updatedMs)}
      WHERE command_id = ${record.commandId}
    `;
  }

  async resolveAlert(id: number, resolvedMs: number): Promise<Alert> {
    const [row] = await this.sql<AlertRow[]>`
      UPDATE alerts SET resolved_at = ${new Date(resolvedMs)} WHERE id = ${id} RETURNING *
    `;
    return withoutKey(alertFromRow(row as AlertRow));
  }

  async acknowledgeAlert(id: number, acknowledgedMs: number): Promise<Alert | null> {
    const [row] = await this.sql<AlertRow[]>`
      UPDATE alerts SET acknowledged_at = COALESCE(acknowledged_at, ${new Date(acknowledgedMs)})
      WHERE id = ${id} RETURNING *
    `;
    return row ? withoutKey(alertFromRow(row)) : null;
  }

  async openAlerts(): Promise<(Alert & { key: string })[]> {
    const rows = await this.sql<AlertRow[]>`SELECT * FROM alerts WHERE resolved_at IS NULL`;
    return rows.map(alertFromRow);
  }

  async recentAlerts(limit: number): Promise<Alert[]> {
    const rows = await this.sql<AlertRow[]>`
      SELECT * FROM alerts ORDER BY raised_at DESC, id DESC LIMIT ${limit}
    `;
    return rows.map((row) => withoutKey(alertFromRow(row)));
  }

  async recentCommands(limit: number): Promise<CommandRecord[]> {
    const rows = await this.sql<CommandRow[]>`
      SELECT * FROM commands ORDER BY issued_at DESC LIMIT ${limit}
    `;
    return rows.map(commandFromRow);
  }

  async healthy(): Promise<boolean> {
    try {
      await this.sql`SELECT 1`;
      return true;
    } catch {
      return false;
    }
  }
}
