import type { DeviceView, Health } from "@museum/api-contract";
import { museum } from "@museum/venue";
import { useEffect, useState } from "react";
import { api } from "./data/api.ts";
import { useLive, useNow } from "./data/hooks.ts";
import { openAlerts, recentAlerts, recentCommands } from "./data/live.ts";
import { GalleryCard } from "./ui/GalleryCard.tsx";
import { MapPage } from "./ui/map/MapPage.tsx";
import { RobotCard } from "./ui/RobotCard.tsx";
import { AlertsPanel, CommandLog, DeviceTable } from "./ui/Sidebar.tsx";

const HEALTH_POLL_MS = 10_000;

type View = "operations" | "map";

function byKind<K extends DeviceView["kind"]>(devices: Iterable<DeviceView>, kind: K) {
  return [...devices].filter((d): d is Extract<DeviceView, { kind: K }> => d.kind === kind);
}

function useHealth(): Health | null {
  const [health, setHealth] = useState<Health | null>(null);
  useEffect(() => {
    const load = () =>
      api
        .health()
        .then(setHealth)
        .catch(() => setHealth(null));
    load();
    const timer = setInterval(load, HEALTH_POLL_MS);
    return () => clearInterval(timer);
  }, []);
  return health;
}

export function App() {
  const live = useLive();
  const now = useNow();
  const health = useHealth();
  const [view, setView] = useState<View>("operations");

  const devices = [...live.devices.values()];
  const robots = byKind(devices, "robot");
  const artworkNodes = byKind(devices, "artwork");
  const roomNodes = byKind(devices, "room");
  const galleries = museum.rooms.filter((room) => room.public);
  const commands = recentCommands(live, 15);

  return (
    <div className="app">
      <header className="topbar">
        <div>
          <h1>Museum Operations</h1>
          <p className="muted">{museum.name}</p>
        </div>
        <nav className="tabs">
          <button
            type="button"
            className={view === "operations" ? "active" : ""}
            onClick={() => setView("operations")}
          >
            Operations
          </button>
          <button
            type="button"
            className={view === "map" ? "active" : ""}
            onClick={() => setView("map")}
          >
            Museum map
          </button>
        </nav>
        <div className="status">
          <span className={`dot ${live.connected ? "ok" : "down"}`} />
          {live.connected ? "Live" : "Reconnecting…"}
          <span className={`dot ${health?.broker ? "ok" : "down"}`} />
          Broker
          <span className={`dot ${health?.database ? "ok" : "down"}`} />
          Database
        </div>
      </header>

      {!live.ready ? (
        <p className="splash muted">Connecting to the museum…</p>
      ) : view === "map" ? (
        <MapPage alerts={openAlerts(live)} />
      ) : (
        <main className="layout">
          <div className="main-column">
            <section>
              <h2 className="section-title">Robots</h2>
              <div className="grid robots">
                {robots.map((robot) => (
                  <RobotCard
                    key={robot.id}
                    robot={robot}
                    rooms={museum.rooms}
                    lastCommand={commands.find((c) => c.deviceId === robot.id)}
                    now={now}
                  />
                ))}
              </div>
            </section>
            <section>
              <h2 className="section-title">Galleries</h2>
              <div className="grid galleries">
                {galleries.map((room) => (
                  <GalleryCard
                    key={room.id}
                    room={room}
                    roomNode={roomNodes.find((n) => n.roomId === room.id)}
                    artworks={artworkNodes.filter((n) => n.roomId === room.id)}
                    now={now}
                  />
                ))}
              </div>
            </section>
          </div>
          <aside className="side-column">
            <AlertsPanel open={openAlerts(live)} recent={recentAlerts(live, 30)} now={now} />
            <CommandLog commands={commands} />
            <DeviceTable devices={devices} now={now} />
          </aside>
        </main>
      )}
    </div>
  );
}
