import type { Alert, CommandRecord, DeviceView } from "@museum/api-contract";
import { useState } from "react";
import { api } from "../data/api.ts";
import { ago, clock } from "../data/format.ts";
import { deviceName } from "../names.ts";
import { ConnectivityBadge, Panel, SeverityBadge } from "./parts.tsx";

export function AlertsPanel({
  open,
  recent,
  now,
}: {
  open: readonly Alert[];
  recent: readonly Alert[];
  now: number;
}) {
  const [busy, setBusy] = useState<number | null>(null);
  const acknowledge = (id: number) => {
    setBusy(id);
    api
      .acknowledge(id)
      .catch(() => {})
      .finally(() => setBusy(null));
  };
  const history = recent.filter((a) => a.resolvedMs !== null);

  return (
    <Panel title="Alerts" aside={<span className="count">{open.length} open</span>}>
      {open.length === 0 ? (
        <p className="muted">Everything is within safe limits.</p>
      ) : (
        <ul className="alerts">
          {open.map((alert) => (
            <li key={alert.id} className={`alert severity-${alert.severity}`}>
              <div className="alert-line">
                <SeverityBadge severity={alert.severity} />
                <span className="muted small">{ago(alert.raisedMs, now)}</span>
              </div>
              <p>{alert.message}</p>
              {alert.acknowledgedMs === null ? (
                <button
                  type="button"
                  disabled={busy === alert.id}
                  onClick={() => acknowledge(alert.id)}
                >
                  Acknowledge
                </button>
              ) : (
                <span className="muted small">Acknowledged {ago(alert.acknowledgedMs, now)}</span>
              )}
            </li>
          ))}
        </ul>
      )}
      {history.length > 0 && (
        <details className="history">
          <summary>Recently resolved ({history.length})</summary>
          <ul>
            {history.map((alert) => (
              <li key={alert.id} className="muted small">
                {clock(alert.raisedMs)} · {alert.message}
              </li>
            ))}
          </ul>
        </details>
      )}
    </Panel>
  );
}

export function CommandLog({ commands }: { commands: readonly CommandRecord[] }) {
  return (
    <Panel title="Commands">
      {commands.length === 0 ? (
        <p className="muted">No commands sent yet.</p>
      ) : (
        <table className="table">
          <tbody>
            {commands.map((command) => (
              <tr key={command.commandId}>
                <td className="muted small">{clock(command.issuedMs)}</td>
                <td title={command.deviceId}>{deviceName(command.deviceId)}</td>
                <td>{command.action}</td>
                <td className={`status-${command.status}`} title={command.detail ?? undefined}>
                  {command.status}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </Panel>
  );
}

export function DeviceTable({ devices, now }: { devices: readonly DeviceView[]; now: number }) {
  const online = devices.filter((d) => d.connectivity === "online").length;
  return (
    <Panel
      title="Devices"
      aside={
        <span className="count">
          {online}/{devices.length} online
        </span>
      }
    >
      <table className="table">
        <tbody>
          {devices.map((device) => (
            <tr key={device.id}>
              <td>
                {deviceName(device.id)}
                <span className="muted small device-id">{device.id}</span>
              </td>
              <td className="muted small">{device.runtime}</td>
              <td className="muted small">{ago(device.lastSeenMs, now)}</td>
              <td>
                <ConnectivityBadge connectivity={device.connectivity} />
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </Panel>
  );
}
