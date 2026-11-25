import {
  type Alert,
  bandSeverity,
  PAINTING_LIMITS,
  type WorldSnapshot,
} from "@museum/api-contract";
import type { Artwork } from "@museum/collection";
import type { Floor } from "@museum/venue";
import { useEffect, useMemo, useRef, useState } from "react";
import { titleCase } from "../../data/format.ts";
import {
  ART_PX,
  drawSprite,
  ROBOT_SPRITE,
  ROBOT_STATE_COLORS,
  SHIRT_COLORS,
  SKIN_TONES,
  TILE_PX,
  VISITOR_FRAMES,
} from "./pixels.ts";
import { drawStatic, type HungPainting, mapSize } from "./scene.ts";

const SNAPSHOT_INTERVAL_MS = 250;
const ROOM_ALERT_KINDS = new Set(["temperature", "humidity", "light", "vibration", "room-crowded"]);

interface MuseumMapProps {
  floor: Floor;
  artworks: readonly Artwork[];
  snapshot: WorldSnapshot;
  receivedAt: number;
  alerts: readonly Alert[];
}

interface Tracked {
  from: { x: number; y: number };
  to: { x: number; y: number };
}

type Hover =
  | { kind: "painting"; painting: HungPainting; x: number; y: number }
  | { kind: "robot"; id: string; state: string; target: string | null; x: number; y: number };

const lerp = (a: number, b: number, t: number) => a + (b - a) * t;

const TONE: Readonly<Record<string, string>> = {
  ok: "#7ee787",
  warning: "#e3b341",
  critical: "#ff7b72",
};

const FAULT_BADGES: Readonly<Record<string, string>> = {
  "hvac-failure": "AC failure",
  sunlight: "Sunlight",
};

function drawRoomCard(
  ctx: CanvasRenderingContext2D,
  floor: Floor,
  room: WorldSnapshot["rooms"][number],
  faults: WorldSnapshot["faults"],
): void {
  const info = floor.room(room.id);
  const left = info.bounds.x * TILE_PX + 6;
  let top = info.bounds.y * TILE_PX + 6;
  const title = info.public
    ? `${info.name}  ·  ${room.visitors}/${info.capacity} people`
    : info.name;
  const readings = info.public
    ? [
        {
          text: `${room.temperatureC.toFixed(1)}°C`,
          tone: bandSeverity(room.temperatureC, PAINTING_LIMITS.temperature) ?? "ok",
        },
        {
          text: `${Math.round(room.humidityPct)}% RH`,
          tone: bandSeverity(room.humidityPct, PAINTING_LIMITS.humidity) ?? "ok",
        },
        {
          text: `${Math.round(room.lux)} lx`,
          tone: bandSeverity(room.lux, PAINTING_LIMITS.light) ?? "ok",
        },
      ]
    : [];
  const badges = faults
    .filter((f) => f.roomId === room.id)
    .map((f) => FAULT_BADGES[f.kind] ?? f.kind);

  ctx.font = "600 12px Inter, system-ui, sans-serif";
  const titleWidth = ctx.measureText(title).width;
  ctx.font = "11px Inter, system-ui, sans-serif";
  const readingsWidth = readings.reduce((w, r) => w + ctx.measureText(r.text).width + 10, 0);
  const width = Math.max(titleWidth, readingsWidth) + 14;
  const height = readings.length > 0 ? 36 : 20;

  ctx.fillStyle = "rgba(13,17,23,0.85)";
  ctx.fillRect(left, top, width, height);
  ctx.font = "600 12px Inter, system-ui, sans-serif";
  ctx.fillStyle = "#e6edf3";
  ctx.fillText(title, left + 7, top + 14);

  if (readings.length > 0) {
    ctx.font = "11px Inter, system-ui, sans-serif";
    let x = left + 7;
    for (const reading of readings) {
      ctx.fillStyle = TONE[reading.tone] ?? "#e6edf3";
      ctx.fillText(reading.text, x, top + 29);
      x += ctx.measureText(reading.text).width + 10;
    }
  }

  top += height + 4;
  ctx.font = "600 11px Inter, system-ui, sans-serif";
  for (const badge of badges) {
    const w = ctx.measureText(badge).width + 12;
    ctx.fillStyle = "#da3633";
    ctx.fillRect(left, top, w, 16);
    ctx.fillStyle = "#ffffff";
    ctx.fillText(badge, left + 6, top + 12);
    top += 20;
  }
}

export function MuseumMap({ floor, artworks, snapshot, receivedAt, alerts }: MuseumMapProps) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const staticLayer = useRef<HTMLCanvasElement | null>(null);
  const paintings = useRef<HungPainting[]>([]);
  const tracked = useRef(new Map<string, Tracked>());
  const latest = useRef({ snapshot, receivedAt, alerts });
  const [hover, setHover] = useState<Hover | null>(null);
  const { widthPx, heightPx } = useMemo(() => mapSize(floor), [floor]);
  const capacities = useMemo(
    () => new Map(floor.venue.rooms.map((room) => [room.id, room.capacity])),
    [floor],
  );

  useEffect(() => {
    const layer = document.createElement("canvas");
    layer.width = widthPx;
    layer.height = heightPx;
    const ctx = layer.getContext("2d");
    if (!ctx) return;
    paintings.current = drawStatic(ctx, floor, artworks);
    staticLayer.current = layer;
  }, [floor, artworks, widthPx, heightPx]);

  useEffect(() => {
    const positions = tracked.current;
    const progress = Math.min(
      1,
      (performance.now() - latest.current.receivedAt) / SNAPSHOT_INTERVAL_MS,
    );
    const seen = new Set<string>();
    const update = (key: string, x: number, y: number) => {
      seen.add(key);
      const current = positions.get(key);
      const from = current
        ? {
            x: lerp(current.from.x, current.to.x, progress),
            y: lerp(current.from.y, current.to.y, progress),
          }
        : { x, y };
      positions.set(key, { from, to: { x, y } });
    };
    for (const v of snapshot.visitors) update(`v${v.id}`, v.x, v.y);
    for (const r of snapshot.robots) update(`r${r.id}`, r.x, r.y);
    for (const key of positions.keys()) if (!seen.has(key)) positions.delete(key);
    latest.current = { snapshot, receivedAt, alerts };
  }, [snapshot, receivedAt, alerts]);

  useEffect(() => {
    const canvas = canvasRef.current;
    const ctx = canvas?.getContext("2d");
    if (!canvas || !ctx) return;
    const scale = window.devicePixelRatio || 1;
    canvas.width = widthPx * scale;
    canvas.height = heightPx * scale;
    ctx.setTransform(scale, 0, 0, scale, 0, 0);
    ctx.imageSmoothingEnabled = false;

    let frame = 0;
    const render = (now: number) => {
      const { snapshot: world, receivedAt: at, alerts: open } = latest.current;
      const t = Math.min(1, (now - at) / SNAPSHOT_INTERVAL_MS);
      const place = (key: string) => {
        const p = tracked.current.get(key);
        return p ? { x: lerp(p.from.x, p.to.x, t), y: lerp(p.from.y, p.to.y, t) } : null;
      };

      ctx.clearRect(0, 0, widthPx, heightPx);
      if (staticLayer.current) ctx.drawImage(staticLayer.current, 0, 0);

      for (const room of world.rooms) {
        const capacity = capacities.get(room.id) ?? 0;
        if (capacity <= 0) continue;
        const ratio = room.visitors / capacity;
        if (ratio < 0.6) continue;
        const { x, y, w, h } = floor.room(room.id).bounds;
        ctx.fillStyle = `rgba(248, 81, 73, ${Math.min(0.35, (ratio - 0.6) * 0.6)})`;
        ctx.fillRect(x * TILE_PX, y * TILE_PX, w * TILE_PX, h * TILE_PX);
      }

      const pulse = 0.55 + 0.45 * Math.sin(now / 250);
      for (const alert of open) {
        if (!alert.roomId || !ROOM_ALERT_KINDS.has(alert.kind)) continue;
        const { x, y, w, h } = floor.room(alert.roomId).bounds;
        ctx.strokeStyle =
          alert.severity === "critical" ? `rgba(248,81,73,${pulse})` : `rgba(227,179,65,${pulse})`;
        ctx.lineWidth = 3;
        ctx.strokeRect(x * TILE_PX + 3, y * TILE_PX + 3, w * TILE_PX - 6, h * TILE_PX - 6);
      }

      const step = Math.floor(now / 220) % 2;
      for (const visitor of world.visitors) {
        const p = place(`v${visitor.id}`);
        if (!p) continue;
        const moving = tracked.current.get(`v${visitor.id}`);
        const walking = moving && (moving.from.x !== moving.to.x || moving.from.y !== moving.to.y);
        const sprite = VISITOR_FRAMES[walking ? step : 0] ?? [];
        drawSprite(
          ctx,
          sprite,
          {
            h: SKIN_TONES[visitor.look % SKIN_TONES.length] ?? "#f1c9a5",
            s: SHIRT_COLORS[visitor.look % SHIRT_COLORS.length] ?? "#61afef",
            l: "#2d3340",
          },
          Math.round(p.x * TILE_PX - 2.5 * ART_PX),
          Math.round(p.y * TILE_PX - 8 * ART_PX),
        );
      }

      ctx.font = "600 11px Inter, system-ui, sans-serif";
      ctx.textAlign = "center";
      for (const robot of world.robots) {
        const p = place(`r${robot.id}`);
        if (!p) continue;
        const color = ROBOT_STATE_COLORS[robot.state] ?? ROBOT_STATE_COLORS.idle ?? "#5cc8ff";
        const blink = robot.state === "emergency-stop" && Math.floor(now / 300) % 2 === 0;
        const left = Math.round(p.x * TILE_PX - 4.5 * ART_PX);
        const top = Math.round(p.y * TILE_PX - 9 * ART_PX);
        drawSprite(
          ctx,
          ROBOT_SPRITE,
          {
            a: "#9aa4b0",
            w: "#e9eef3",
            d: "#1b2129",
            e: color,
            r: blink ? "#1b2129" : color,
            k: "#2b3138",
          },
          left,
          top,
        );
        ctx.fillStyle = "rgba(13,17,23,0.85)";
        ctx.fillRect(p.x * TILE_PX - 26, top - 16, 52, 14);
        ctx.fillStyle = color;
        ctx.fillText(robot.id, p.x * TILE_PX, top - 5);
      }

      ctx.textAlign = "left";
      for (const room of world.rooms) {
        drawRoomCard(ctx, floor, room, world.faults);
      }
      const outside = floor.venue.grid.height - 1.2;
      ctx.font = "italic 12px Inter, system-ui, sans-serif";
      ctx.fillStyle = "#5d6673";
      ctx.fillText("Rest of the museum (not simulated)", TILE_PX * 1, outside * TILE_PX);

      frame = requestAnimationFrame(render);
    };
    frame = requestAnimationFrame(render);
    return () => cancelAnimationFrame(frame);
  }, [floor, widthPx, heightPx, capacities]);

  const onMove = (event: React.MouseEvent<HTMLCanvasElement>) => {
    const rect = event.currentTarget.getBoundingClientRect();
    const x = ((event.clientX - rect.left) / rect.width) * widthPx;
    const y = ((event.clientY - rect.top) / rect.height) * heightPx;
    const robot = latest.current.snapshot.robots.find(
      (r) => Math.hypot(r.x * TILE_PX - x, r.y * TILE_PX - y) < TILE_PX * 0.8,
    );
    if (robot) {
      setHover({ kind: "robot", id: robot.id, state: robot.state, target: robot.target, x, y });
      return;
    }
    const painting = paintings.current.find(
      (p) =>
        x >= p.leftPx - 3 &&
        x <= p.leftPx + p.widthPx + 3 &&
        y >= p.topPx - 3 &&
        y <= p.topPx + p.heightPx + 3,
    );
    setHover(painting ? { kind: "painting", painting, x, y } : null);
  };

  return (
    <div className="map-frame" style={{ aspectRatio: `${widthPx} / ${heightPx}` }}>
      <canvas
        ref={canvasRef}
        className="map-canvas"
        style={{ width: "100%", height: "100%" }}
        onMouseMove={onMove}
        onMouseLeave={() => setHover(null)}
      />
      {hover && (
        <div
          className="map-tooltip"
          style={{ left: `${(hover.x / widthPx) * 100}%`, top: `${(hover.y / heightPx) * 100}%` }}
        >
          {hover.kind === "painting" ? (
            <>
              <strong>{hover.painting.artwork.title}</strong>
              <span>
                {hover.painting.artwork.artist ?? "Unknown artist"}
                {hover.painting.artwork.date ? `, ${hover.painting.artwork.date}` : ""}
              </span>
              {hover.painting.artwork.highlight && <span className="tag">Highlight</span>}
            </>
          ) : (
            <>
              <strong>{hover.id}</strong>
              <span>
                {titleCase(hover.state)}
                {hover.target ? ` → ${hover.target}` : ""}
              </span>
            </>
          )}
        </div>
      )}
    </div>
  );
}
