import type { Health, WorldSnapshot } from "@museum/api-contract";
import { museum } from "@museum/venue";
import { useNow } from "../data/hooks.ts";
import { type LiveState, openAlerts, recentAlerts, recentCommands } from "../data/live.ts";
import { isArtworkNode } from "../guide/climate.ts";
import type { RobotDevice } from "../guide/presence.ts";
import { GalleryCard } from "../ui/GalleryCard.tsx";
import { RobotActivity } from "../ui/RobotActivity.tsx";
import { RobotCard } from "../ui/RobotCard.tsx";
import { AlertsPanel, CommandLog, DeviceTable } from "../ui/Sidebar.tsx";
import { Scenarios } from "./Scenarios.tsx";

function Connections({ health, live }: { health: Health | null; live: boolean }) {
  const links = [
    { label: "Live feed", up: live },
    { label: "MQTT broker", up: health?.broker === true },
    { label: "Database", up: health?.database === true },
    { label: "Knowledge", up: health?.knowledge === true },
  ];
  return (
    <div className="connections">
      {links.map((link) => (
        <span key={link.label}>
          <i className={`dot ${link.up ? "ok" : "down"}`} />
          {link.label}
        </span>
      ))}
    </div>
  );
}

interface DevicesPanelProps {
  live: LiveState;
  health: Health | null;
  robot: RobotDevice | undefined;
  world: { snapshot: WorldSnapshot | null; connected: boolean };
}

export function DevicesPanel({ live, health, robot, world }: DevicesPanelProps) {
  const now = useNow();
  const devices = [...live.devices.values()];
  const artworks = devices.filter(isArtworkNode);
  const counters = devices.flatMap((d) => (d.kind === "room" ? [d] : []));
  const commands = recentCommands(live, 50);
  const own = commands.filter((c) => c.deviceId === robot?.id);

  return (
    <>
      <Connections health={health} live={live.connected} />
      <AlertsPanel open={openAlerts(live)} recent={recentAlerts(live, 30)} now={now} />
      <Scenarios
        faults={world.snapshot?.faults ?? []}
        connected={world.connected}
        visitors={(world.snapshot?.rooms ?? []).reduce((sum, r) => sum + r.visitors + r.queue, 0)}
      />
      {robot && <RobotCard robot={robot} lastCommand={own[0]} now={now} />}
      <RobotActivity commands={own} />
      {museum.rooms.map((room) => (
        <GalleryCard
          key={room.id}
          room={room}
          roomNode={
            counters.find((n) => n.roomId === room.id && n.connectivity === "online") ??
            counters.find((n) => n.roomId === room.id)
          }
          artworks={artworks.filter((n) => n.roomId === room.id)}
          now={now}
        />
      ))}
      <DeviceTable devices={devices} now={now} />
      <CommandLog commands={commands.slice(0, 15)} />
    </>
  );
}
