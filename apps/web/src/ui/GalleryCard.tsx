import {
  type Band,
  bandSeverity,
  capacityFor,
  type DeviceView,
  PAINTING_LIMITS,
} from "@museum/api-contract";
import riskModel from "@museum/conservation/model.json";
import type { Room } from "@museum/venue";
import { useMemo } from "react";
import { ago, round } from "../data/format.ts";
import { useHistory } from "../data/hooks.ts";
import { deviceName } from "../names.ts";
import { ConnectivityBadge, Meter, Sparkline } from "./parts.tsx";
import { useCommand } from "./useCommand.ts";

type ArtworkNode = Extract<DeviceView, { kind: "artwork" }>;
type RoomNode = Extract<DeviceView, { kind: "room" }>;

const HISTORY_MINUTES = 30;
const HISTORY_REFRESH_MS = 30_000;
const HIGH_RISK = 0.5;

function riskTone(risk: number | null) {
  if (risk === null) return "ok";
  if (risk >= HIGH_RISK) return "critical";
  return risk >= riskModel.threshold ? "warning" : "ok";
}

function Reading({
  label,
  value,
  unit,
  band,
}: {
  label: string;
  value: number;
  unit: string;
  band: Band;
}) {
  const severity = bandSeverity(value, band) ?? "ok";
  return (
    <div className={`reading tone-${severity}`}>
      <span className="reading-label">{label}</span>
      <span className="reading-value">
        {round(value)}
        {unit}
      </span>
    </div>
  );
}

function ArtworkSensor({ node, now }: { node: ArtworkNode; now: number }) {
  const { send, busy } = useCommand(node.id);
  const history = useHistory(node.id, HISTORY_MINUTES, HISTORY_REFRESH_MS);
  const humidity = useMemo(
    () =>
      history.flatMap((p) =>
        typeof p.values.humidityPct === "number" ? [p.values.humidityPct] : [],
      ),
    [history],
  );
  const t = node.telemetry;

  return (
    <div className={`sensor ${node.alarm ? "alarm" : ""}`}>
      <div className="sensor-header">
        <div>
          <strong>{deviceName(node.id)}</strong>
          <span className="muted small">
            {node.id} · seen {ago(node.lastSeenMs, now)}
          </span>
        </div>
        <ConnectivityBadge connectivity={node.connectivity} />
      </div>
      {t ? (
        <>
          <div className="readings">
            <Reading
              label="Temp"
              value={t.temperatureC}
              unit="°C"
              band={PAINTING_LIMITS.temperature}
            />
            <Reading
              label="Humidity"
              value={t.humidityPct}
              unit="%"
              band={PAINTING_LIMITS.humidity}
            />
            <Reading label="Light" value={t.lux} unit=" lx" band={PAINTING_LIMITS.light} />
            <div className={`reading ${node.alarm ? "tone-critical" : "tone-ok"}`}>
              <span className="reading-label">Vibration</span>
              <span className="reading-value">{round(t.vibrationG, 2)} g</span>
            </div>
            <div
              className={`reading tone-${riskTone(node.risk)}`}
              title="Chance that a reading leaves the safe range within 2 hours"
            >
              <span className="reading-label">Risk 2 h</span>
              <span className="reading-value">
                {node.risk === null ? "–" : `${Math.round(node.risk * 100)}%`}
              </span>
            </div>
          </div>
          <div className="trend">
            <span className="muted small">Humidity, last {HISTORY_MINUTES} min</span>
            <Sparkline values={humidity} label={`${node.id} humidity trend`} />
          </div>
        </>
      ) : (
        <p className="muted small">No readings yet.</p>
      )}
      {node.alarm && (
        <button type="button" disabled={busy} onClick={() => send({ action: "silence-alarm" })}>
          Silence alarm
        </button>
      )}
    </div>
  );
}

interface GalleryCardProps {
  room: Room;
  roomNode: RoomNode | undefined;
  artworks: readonly ArtworkNode[];
  now: number;
}

export function GalleryCard({ room, roomNode, artworks, now }: GalleryCardProps) {
  const visitors = roomNode?.telemetry?.visitors ?? 0;
  const capacity = roomNode ? capacityFor(roomNode, room.capacity) : room.capacity;
  const ratio = capacity > 0 ? visitors / capacity : 0;
  const door = roomNode?.telemetry?.doorOpen;

  return (
    <article className="card gallery">
      <header className="card-header">
        <div>
          <h3>{room.name}</h3>
          <p className="muted">{room.theme}</p>
        </div>
        {roomNode && <ConnectivityBadge connectivity={roomNode.connectivity} />}
      </header>

      <div className="occupancy">
        <span>
          {roomNode?.telemetry ? `${visitors} / ${capacity} visitors` : "No visitor count yet"}
        </span>
        {door !== undefined && door !== null && (
          <span className={`badge ${door ? "severity-warning" : "connectivity-online"}`}>
            Door {door ? "open" : "closed"}
          </span>
        )}
      </div>
      <Meter
        value={visitors}
        max={capacity}
        tone={ratio > 1 ? "critical" : ratio > 0.8 ? "warning" : "ok"}
        label={`${room.name} occupancy`}
      />

      <div className="sensors">
        {artworks.map((node) => (
          <ArtworkSensor key={node.id} node={node} now={now} />
        ))}
      </div>
    </article>
  );
}
