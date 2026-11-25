import type { Alert, FaultKind } from "@museum/api-contract";
import { collection } from "@museum/collection";
import { Floor, museum } from "@museum/venue";
import { useMemo, useState } from "react";
import { world as worldApi } from "../../data/api.ts";
import { useWorld } from "../../data/hooks.ts";
import { Panel } from "../parts.tsx";
import { MuseumMap } from "./MuseumMap.tsx";
import {
  PAINTING_SPRITE,
  ROBOT_SPRITE,
  ROBOT_STATE_COLORS,
  SHIRT_COLORS,
  SKIN_TONES,
  VISITOR_FRAMES,
} from "./pixels.ts";
import { SpriteIcon } from "./SpriteIcon.tsx";

const SCENARIOS: readonly { kind: FaultKind; label: string; effect: string }[] = [
  {
    kind: "hvac-failure",
    label: "Air conditioning failure",
    effect: "Temperature and humidity drift up until a conservation alert fires.",
  },
  {
    kind: "sunlight",
    label: "Direct sunlight",
    effect: "Light on the paintings jumps above the safe level.",
  },
  {
    kind: "touch",
    label: "Visitor touches a painting",
    effect: "The wall sensor raises a vibration alarm.",
  },
  {
    kind: "crowd",
    label: "Tour group of 30",
    effect: "Thirty people walk in; small galleries get crowded.",
  },
];

const FAULT_NAMES: Readonly<Record<FaultKind, string>> = {
  "hvac-failure": "Air conditioning failure",
  sunlight: "Direct sunlight",
  touch: "Touch",
  crowd: "Tour group",
};

const clockLabel = (minutes: number) => {
  const h = Math.floor(minutes / 60);
  const m = Math.floor(minutes % 60);
  return `${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}`;
};

const visitorPalette = { h: SKIN_TONES[0], s: SHIRT_COLORS[1], l: "#2d3340", k: "#1b2129" };
const robotPalette = (color: string) => ({
  a: "#9aa4b0",
  w: "#e9eef3",
  d: "#1b2129",
  e: color,
  r: color,
  k: "#2b3138",
});

function Legend() {
  const states = [
    ["idle", "Idle"],
    ["moving", "Moving"],
    ["guiding", "Guiding"],
    ["emergency-stop", "Emergency stop"],
  ] as const;
  return (
    <div className="legend">
      <span className="legend-item">
        <SpriteIcon sprite={VISITOR_FRAMES[0] ?? []} palette={visitorPalette} label="Visitor" />
        Visitor
      </span>
      {states.map(([state, label]) => (
        <span key={state} className="legend-item">
          <SpriteIcon
            sprite={ROBOT_SPRITE}
            palette={robotPalette(ROBOT_STATE_COLORS[state] ?? "#5cc8ff")}
            label={`Robot, ${label}`}
          />
          Robot: {label}
        </span>
      ))}
      <span className="legend-item">
        <SpriteIcon
          sprite={PAINTING_SPRITE}
          palette={{ f: "#d4a640", c: "#8fa3c2" }}
          label="Highlight"
        />
        Highlight painting
      </span>
      <span className="legend-item">
        <SpriteIcon
          sprite={PAINTING_SPRITE}
          palette={{ f: "#5a3d24", c: "#8fa3c2" }}
          label="Painting"
        />
        Other painting
      </span>
      <span className="legend-item">
        <span className="swatch border-warning" />
        Room with an alert
      </span>
      <span className="legend-item">
        <span className="swatch fill-crowded" />
        Crowded room
      </span>
      <span className="legend-item">
        <span className="tone-dots">
          <i className="ok" />
          <i className="warning" />
          <i className="critical" />
        </span>
        Readings: safe, warning, critical
      </span>
    </div>
  );
}

export function MapPage({ alerts }: { alerts: readonly Alert[] }) {
  const floor = useMemo(() => new Floor(museum), []);
  const galleries = museum.rooms.filter((room) => room.public);
  const { snapshot, receivedAt, connected } = useWorld();
  const [roomId, setRoomId] = useState(galleries[0]?.id ?? "");
  const [error, setError] = useState<string | null>(null);

  const trigger = (kind: FaultKind) => {
    setError(null);
    worldApi.addFault({ kind, roomId }).catch(() => setError("The simulator did not accept that."));
  };

  if (!snapshot) {
    return (
      <p className="splash muted">
        {connected ? "Loading the museum…" : "Waiting for the world simulator (npm run sim)…"}
      </p>
    );
  }

  return (
    <main className="map-page">
      <section className="map-intro">
        <div className="map-status">
          <span className="clock">{clockLabel(snapshot.clockMinutes)}</span>
          <span
            className={`badge ${snapshot.open ? "connectivity-online" : "connectivity-offline"}`}
          >
            {snapshot.open ? "Open" : "Closed"}
          </span>
          <span className="muted">{snapshot.visitors.length} visitors in the wing</span>
          <span className="muted">Clock runs ×{snapshot.speed}</span>
        </div>
        <p className="caption">
          A live, top-down view of the simulated Impressionism wing. Visitors walk in from both
          ends, stop at the real paintings and move between galleries; the robots guide them. Every
          gallery card shows what its wall sensors are reporting. These same readings drive the
          alerts on the Operations tab.
        </p>
        <Legend />
      </section>

      <MuseumMap
        floor={floor}
        artworks={collection.artworks}
        snapshot={snapshot}
        receivedAt={receivedAt}
        alerts={alerts}
      />
      <p className="muted small">
        Hover a painting to see its title, or a robot to see where it is heading.
      </p>

      <div className="map-panels">
        <Panel title="Try a scenario">
          <label className="field">
            <span className="muted small">Gallery</span>
            <select value={roomId} onChange={(event) => setRoomId(event.target.value)}>
              {galleries.map((room) => (
                <option key={room.id} value={room.id}>
                  {room.name}
                </option>
              ))}
            </select>
          </label>
          <div className="scenario-buttons">
            {SCENARIOS.map((scenario) => (
              <button key={scenario.kind} type="button" onClick={() => trigger(scenario.kind)}>
                <strong>{scenario.label}</strong>
                <span className="muted small">{scenario.effect}</span>
              </button>
            ))}
          </div>
          {error && <p className="error">{error}</p>}
          <p className="muted small">
            Gallery 240's sensors are the real Wokwi boards, so scenarios there only move the
            visitors; use the board's sliders for its climate.
          </p>
        </Panel>

        <Panel title="Active faults">
          {snapshot.faults.length === 0 ? (
            <p className="muted">
              None. Air conditioning failure and sunlight stay on until cleared.
            </p>
          ) : (
            <ul className="faults">
              {snapshot.faults.map((fault) => (
                <li key={fault.id}>
                  <span>
                    {FAULT_NAMES[fault.kind]} · {floor.room(fault.roomId).name}
                  </span>
                  <button type="button" onClick={() => void worldApi.clearFault(fault.id)}>
                    Clear
                  </button>
                </li>
              ))}
            </ul>
          )}
        </Panel>
      </div>
    </main>
  );
}
