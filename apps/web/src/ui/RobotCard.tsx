import type { CommandRecord, DeviceView } from "@museum/api-contract";
import { ChimePattern, Expression } from "@museum/protocol";
import { museum } from "@museum/venue";
import { useState } from "react";
import { ago, titleCase } from "../data/format.ts";
import { placeName } from "../guide/turn.ts";
import { deviceName } from "../names.ts";
import { ConnectivityBadge, Meter } from "./parts.tsx";
import { useCommand } from "./useCommand.ts";

type Robot = Extract<DeviceView, { kind: "robot" }>;

interface RobotCardProps {
  robot: Robot;
  lastCommand: CommandRecord | undefined;
  now: number;
}

export function RobotCard({ robot, lastCommand, now }: RobotCardProps) {
  const { send, busy, error } = useCommand(robot.id);
  const destinations = [...museum.exhibits.map((exhibit) => exhibit.id), museum.dock.id];
  const [target, setTarget] = useState(destinations[0] ?? "");
  const t = robot.telemetry;
  const battery = t?.batteryPct ?? 0;
  const roomName = placeName(robot.place);
  const offline = robot.connectivity !== "online";

  return (
    <article className={`card robot state-${t?.state ?? "unknown"}`}>
      <header className="card-header">
        <div>
          <h3>{deviceName(robot.id)}</h3>
          <p className="muted">
            {robot.id} · {robot.runtime === "wokwi" ? "Wokwi board" : "Software twin"} · seen{" "}
            {ago(robot.lastSeenMs, now)}
          </p>
        </div>
        <ConnectivityBadge connectivity={robot.connectivity} />
      </header>

      {t ? (
        <dl className="facts">
          <div>
            <dt>State</dt>
            <dd className="state">{titleCase(t.state)}</dd>
          </div>
          <div>
            <dt>Room</dt>
            <dd>{roomName}</dd>
          </div>
          <div>
            <dt>Obstacle</dt>
            <dd>{t.obstacleCm === null ? "Clear" : `${Math.round(t.obstacleCm)} cm`}</dd>
          </div>
          <div>
            <dt>Battery</dt>
            <dd>
              {Math.round(battery)}%
              <Meter
                value={battery}
                max={100}
                tone={battery < 20 ? "critical" : battery < 40 ? "warning" : "ok"}
                label="Battery"
              />
            </dd>
          </div>
        </dl>
      ) : (
        <p className="muted">No telemetry yet.</p>
      )}

      <div className="controls">
        <div className="control-row">
          <select
            value={target}
            onChange={(event) => setTarget(event.target.value)}
            aria-label="Destination"
          >
            {destinations.map((place) => (
              <option key={place} value={place}>
                {placeName(place)}
              </option>
            ))}
          </select>
          <button
            type="button"
            disabled={busy || offline}
            onClick={() => send({ action: "move-to", target })}
          >
            Go
          </button>
        </div>
        <div className="control-row">
          <button type="button" disabled={busy || offline} onClick={() => send({ action: "stop" })}>
            Stop
          </button>
          <button
            type="button"
            disabled={busy || offline}
            onClick={() => send({ action: "resume" })}
          >
            Resume
          </button>
          <button type="button" disabled={busy || offline} onClick={() => send({ action: "dock" })}>
            Dock
          </button>
        </div>
        <div className="control-row">
          <select
            defaultValue=""
            disabled={busy || offline}
            aria-label="Expression"
            onChange={(event) => {
              if (event.target.value)
                send({ action: "set-expression", expression: event.target.value });
              event.target.value = "";
            }}
          >
            <option value="">Face…</option>
            {Expression.options.map((expression) => (
              <option key={expression} value={expression}>
                {titleCase(expression)}
              </option>
            ))}
          </select>
          <select
            defaultValue=""
            disabled={busy || offline}
            aria-label="Chime"
            onChange={(event) => {
              if (event.target.value) send({ action: "chime", pattern: event.target.value });
              event.target.value = "";
            }}
          >
            <option value="">Chime…</option>
            {ChimePattern.options.map((pattern) => (
              <option key={pattern} value={pattern}>
                {titleCase(pattern)}
              </option>
            ))}
          </select>
        </div>
      </div>

      {error && <p className="error">{error}</p>}
      {lastCommand && (
        <p className="muted small">
          Last command: {lastCommand.action} →{" "}
          <span className={`status-${lastCommand.status}`}>{lastCommand.status}</span>
          {lastCommand.detail ? ` (${lastCommand.detail})` : ""}
        </p>
      )}
    </article>
  );
}
