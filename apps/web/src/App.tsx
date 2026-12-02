import type { Health } from "@museum/api-contract";
import { Floor, museum } from "@museum/venue";
import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { api } from "./data/api.ts";
import { useLive, useNow, useStaff, useWorld, type WorldFeed } from "./data/hooks.ts";
import { type LiveState, openAlerts } from "./data/live.ts";
import { ArtworkCard } from "./guide/ArtworkCard.tsx";
import { doorIsOpen, liveMessage, roomClimate, visitorCount } from "./guide/climate.ts";
import { GuidePanel } from "./guide/GuidePanel.tsx";
import { faceOf, type Mood, type RobotDevice } from "./guide/presence.ts";
import { useGuide } from "./guide/useGuide.ts";
import { useSpeaker } from "./guide/voice.ts";
import { USHER_NAME } from "./names.ts";
import { DevicesPanel } from "./panels/DevicesPanel.tsx";
import { Drawer } from "./panels/Drawer.tsx";
import { StaffSignIn } from "./StaffSignIn.tsx";
import type { Face } from "./scene/face.ts";
import type { SceneRobot } from "./scene/GalleryScene.tsx";
import type { RobotSample } from "./scene/Robot.tsx";
import { type HungWork, workAt, workOf } from "./scene/works.ts";
import { type CameraView, type PanelId, TopBar } from "./TopBar.tsx";
import { DecisionLog } from "./ui/trace/DecisionLog.tsx";

const GalleryScene = lazy(() => import("./scene/GalleryScene.tsx"));

const HEALTH_POLL_MS = 10_000;
const BUBBLE_MS = 7000;
const floor = new Floor(museum);

const roleOf = (robotId: string) => {
  const device = museum.devices.find((d) => d.id === robotId);
  return device?.kind === "robot" ? device.role : null;
};

function usherFace(robot: RobotDevice | undefined, talking: boolean): Face {
  if (robot?.connectivity !== "online") return "offline";
  const state = robot.telemetry?.state;
  if (state === "emergency-stop" || state === "fault") return "alarm";
  if (talking) return "speaking";
  return state === "moving" ? "neutral" : "happy";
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

const SENSOR_SHOWN_CM = 200;

function sensorCaption(sample: RobotSample | null): string | null {
  const cm = sample?.sensorCm;
  if (cm === undefined || cm === null) return null;
  const reading = `Distance sensor ${Math.round(cm)} cm`;
  if (sample?.waiting) return `Excuse me, may I pass? (${reading})`;
  return sample?.travelling && cm < SENSOR_SHOWN_CM ? `${reading}, slowing` : null;
}

function useRobotSample(
  world: WorldFeed,
  robot: RobotDevice | undefined,
  home: string = museum.dock.id,
): RobotSample | null {
  const simulated = world.connected
    ? world.snapshot?.robots.find((r) => r.id === robot?.id)
    : undefined;
  const x = simulated?.x;
  const y = simulated?.y;
  const waiting = simulated?.waiting === true;
  const travelling = simulated?.state === "moving" && !waiting;
  const heading = simulated?.heading;
  const sensorCm = simulated?.sensorCm;
  const place = robot?.place ?? home;

  return useMemo(() => {
    if (x !== undefined && y !== undefined) {
      return { position: { x, y }, atMs: world.receivedAt, travelling, waiting, heading, sensorCm };
    }
    return {
      position: floor.place(floor.isPlace(place) ? place : home),
      atMs: performance.now(),
    };
  }, [x, y, travelling, waiting, heading, sensorCm, place, home, world.receivedAt]);
}

interface GalleryProps {
  live: LiveState;
  health: Health | null;
  staff: ReturnType<typeof useStaff>;
}

function Gallery({ live, health, staff }: GalleryProps) {
  const [signingIn, setSigningIn] = useState(false);
  const allRobots = [...live.devices.values()].flatMap((d) => (d.kind === "robot" ? [d] : []));
  const robots = allRobots.filter((r) => roleOf(r.id) === "guide");
  const usher = allRobots.find((r) => roleOf(r.id) === "usher");
  const [chosen, setChosen] = useState<string | null>(null);
  const [automatic] = useState(
    () => (robots.find((r) => r.connectivity === "online") ?? robots[0])?.id ?? "",
  );
  const robotId = chosen ?? automatic;
  const robot = robots.find((r) => r.id === robotId);
  const now = useNow(1000);

  const guide = useGuide(robotId, live.tours, live.speech);
  const world = useWorld();
  const sample = useRobotSample(world, robot);
  const usherSample = useRobotSample(world, usher, museum.stations[0]?.id);
  const usherVoice = usher ? live.voices.get(usher.id) : undefined;
  const usherTalking = usherVoice !== undefined && now - usherVoice.atMs < BUBBLE_MS;
  const usherSpeaker = useSpeaker(usher?.id ?? "");
  const usherSpeak = usherSpeaker.speak;
  const spokenAt = useRef(0);
  const usherUrgent = usherVoice?.urgent ?? false;
  const usherText = usherVoice?.text;
  const usherSaidAt = usherVoice?.atMs ?? 0;
  useEffect(() => {
    if (!usherText || usherSaidAt <= spokenAt.current) return;
    spokenAt.current = usherSaidAt;
    if (Date.now() - usherSaidAt > BUBBLE_MS) return;
    usherSpeak(usherText, { queued: !usherUrgent });
  }, [usherText, usherSaidAt, usherUrgent, usherSpeak]);
  const usherSpeaking = usherSpeaker.speaking;
  const amiSpeaking = guide.speaker.speaking;
  const { duck } = guide.speaker;
  const { hush } = guide.listener;
  const answering = guide.busy !== "idle";
  useEffect(() => duck(usherSpeaking), [duck, usherSpeaking]);
  useEffect(
    () => hush(usherSpeaking || amiSpeaking || answering),
    [hush, usherSpeaking, amiSpeaking, answering],
  );
  const [view, setView] = useState<CameraView>("ami");
  const [panel, setPanel] = useState<PanelId | null>(null);
  const [pinned, setPinned] = useState<string | null>(null);

  const devices = [...live.devices.values()];
  const alerts = openAlerts(live);
  const pressing = alerts.filter((a) => a.severity !== "info" && a.acknowledgedMs === null);
  const urgent = pressing[0];
  const tourWork = guide.touring
    ? workOf(guide.live?.plan.stops[guide.live.plan.current]?.artworkId ?? null)
    : undefined;
  const robotWork = tourWork ?? workAt(robot?.place ?? null);
  const focus = workAt(pinned) ?? robotWork;
  const visitors = (world.connected ? world.snapshot?.visitors : undefined) ?? [];

  const robotExhibit = robotWork?.exhibit.id;
  useEffect(() => {
    if (robotExhibit) setPinned(null);
  }, [robotExhibit]);

  const mood: Mood = {
    robot,
    tour: guide.live,
    listening: guide.listener.state,
    busy: guide.busy,
    speaking: guide.speaking,
    failed: guide.failed,
  };

  const select = useCallback((exhibitId: string) => setPinned(exhibitId), []);

  const takeMeThere = (work: HungWork) => {
    setPinned(null);
    if (guide.touring || !staff.staff) {
      void guide.ask(`I'd like to see "${work.artwork.title}" next.`);
      return;
    }
    api.command(robotId, { action: "move-to", target: work.exhibit.id }).catch(() => {});
  };

  const togglePanel = (id: PanelId) => setPanel((current) => (current === id ? null : id));

  const room = world.connected ? world.snapshot?.rooms[0] : undefined;
  const sceneRobots: SceneRobot[] = [
    {
      id: robotId,
      look: "guide",
      sample,
      face: faceOf(mood),
      caption: sensorCaption(sample),
      screen: null,
      followed: view !== "milo",
    },
    ...(usher
      ? [
          {
            id: usher.id,
            look: "usher" as const,
            sample: usherSample,
            face: usherFace(usher, usherTalking),
            caption: usherTalking && view !== "milo" ? (usherVoice?.text ?? null) : null,
            screen: usher.connectivity === "online" ? usher.telemetry?.message || null : null,
            followed: view === "milo",
          },
        ]
      : []),
  ];

  return (
    <>
      <Suspense fallback={<p className="splash">Opening the gallery…</p>}>
        <GalleryScene
          robots={sceneRobots}
          visitors={visitors}
          activeExhibit={focus?.exhibit.id ?? null}
          effects={{
            doorOpen: doorIsOpen(devices),
            queue: room?.queue ?? 0,
            climateUnit: room?.assist.climate ?? false,
            blinds: room?.assist.blinds ?? false,
            sunlight: world.snapshot?.faults.some((f) => f.kind === "sunlight") ?? false,
          }}
          explore={view === "free"}
          onSelect={select}
        />
      </Suspense>
      <div className="vignette" />
      <TopBar
        robots={robots}
        robotId={robotId}
        onRobot={setChosen}
        focus={focus?.exhibit.id ?? null}
        onSelect={select}
        voice={guide.speaker.enabled}
        voiceSupported={guide.speaker.supported}
        onVoice={() => {
          if (guide.speaker.enabled) guide.speaker.silence();
          guide.speaker.setEnabled(!guide.speaker.enabled);
        }}
        usherVoice={usherSpeaker.enabled}
        onUsherVoice={() => {
          if (usherSpeaker.enabled) usherSpeaker.silence();
          usherSpeaker.setEnabled(!usherSpeaker.enabled);
        }}
        view={view}
        onView={setView}
        panel={panel}
        onPanel={togglePanel}
        alerts={alerts.length}
        staff={staff.staff}
        onSignIn={() => setSigningIn(true)}
        onSignOut={() => {
          setPanel(null);
          void staff.signOut();
        }}
      />
      {signingIn && <StaffSignIn onSubmit={staff.signIn} onClose={() => setSigningIn(false)} />}
      <div className="banners" role="status">
        {!live.connected && <p className="banner warning">Reconnecting to the museum…</p>}
        {!world.connected && (
          <p className="banner">
            World simulator not running: no visitors, and Ami's position is approximate (npm run
            sim)
          </p>
        )}
        {usherTalking && (
          <p className="banner usher">
            {USHER_NAME}: {usherVoice?.text}
          </p>
        )}
        {urgent && (
          <button
            type="button"
            className={`banner ${urgent.severity}`}
            onClick={() => setPanel("devices")}
          >
            {liveMessage(urgent, devices)}
            {pressing.length > 1 && ` · +${pressing.length - 1} more`}
          </button>
        )}
        {view === "free" && <p className="banner">Drag to look around · scroll to zoom</p>}
      </div>
      <ArtworkCard
        focus={focus}
        climate={roomClimate(devices)}
        visitorsCounted={visitorCount(devices)}
        robot={sample?.position ?? null}
        visitors={visitors}
        canGuide={robot?.connectivity === "online" && guide.ready}
        robotIsThere={focus !== undefined && robot?.place === focus.exhibit.id}
        onTakeMeThere={takeMeThere}
      />
      <GuidePanel guide={guide} mood={mood} focus={focus} />
      <p className="disclaimer">
        Simulated gallery · real artworks · not affiliated with the Art Institute of Chicago
      </p>
      {staff.staff && panel === "devices" && (
        <Drawer
          title="Sensors & devices"
          subtitle="What the gallery is reporting right now"
          onClose={() => setPanel(null)}
        >
          <DevicesPanel live={live} health={health} robot={robot} world={world} />
        </Drawer>
      )}
      {staff.staff && panel === "decisions" && (
        <Drawer
          wide
          title="How Ami decided"
          subtitle="What Ami heard, did and said, newest first"
          onClose={() => setPanel(null)}
        >
          <DecisionLog current={guide.conversation} />
        </Drawer>
      )}
    </>
  );
}

export function App() {
  const staff = useStaff();
  const live = useLive(staff.staff);
  const health = useHealth();
  return (
    <main className="stage">
      {live.ready ? (
        <Gallery live={live} health={health} staff={staff} />
      ) : (
        <p className="splash">Connecting to the museum…</p>
      )}
    </main>
  );
}
