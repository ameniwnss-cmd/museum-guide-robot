import type { Artwork } from "@museum/collection";
import { type Floor, REST_OF_MUSEUM, type WallSide } from "@museum/venue";
import { ART_PX, block, hash, pixel, TILE_ART, TILE_PX } from "./pixels.ts";

export interface HungPainting {
  readonly artwork: Artwork;
  readonly leftPx: number;
  readonly topPx: number;
  readonly widthPx: number;
  readonly heightPx: number;
}

type FloorStyle = "wood" | "parquet" | "metal";

const FLOOR_STYLES: Readonly<Record<string, FloorStyle>> = {
  "gallery-241": "parquet",
  "gallery-242": "parquet",
  "robot-bay": "metal",
};

const WALL = "#2a2420";
const OUTER_WALL = "#14110e";
const OUTSIDE = "#191c21";
const OUTSIDE_SPECK = "#20242a";

function floorPixel(style: FloorStyle, tileX: number, tileY: number, x: number, y: number): string {
  const artX = tileX * TILE_ART + x;
  const artY = tileY * TILE_ART + y;
  if (style === "metal") {
    return (x + y) % 4 === 0 && x % 2 === 0 ? "#4a515a" : "#3a4048";
  }
  if (style === "parquet") {
    const blockX = Math.floor(artX / 4);
    const blockY = Math.floor(artY / 4);
    const light = (blockX + blockY) % 2 === 0;
    const grain = (light ? artY : artX) % 4 === 0;
    if (grain) return light ? "#8f6140" : "#7b5235";
    return light ? "#a06d48" : "#8a5c3c";
  }
  const row = Math.floor(artY / 2);
  const seam = (artX + row * 5) % 12 === 0;
  if (seam || artY % 2 === 1) return seam ? "#5c3d28" : row % 2 ? "#7f5536" : "#865a39";
  return hash(row, Math.floor(artX / 12)) > 0.5 ? "#8c5e3c" : "#936341";
}

function paintingRect(side: WallSide, tileX: number, tileY: number) {
  const left = tileX * TILE_ART;
  const top = tileY * TILE_ART;
  switch (side) {
    case "n":
      return { x: left + 1, y: top + 2, w: 6, h: 5 };
    case "s":
      return { x: left + 1, y: top + TILE_ART - 7, w: 6, h: 5 };
    case "w":
      return { x: left + 2, y: top + 1, w: 5, h: 6 };
    case "e":
      return { x: left + TILE_ART - 7, y: top + 1, w: 5, h: 6 };
  }
}

export function drawStatic(
  ctx: CanvasRenderingContext2D,
  floor: Floor,
  artworks: readonly Artwork[],
): HungPainting[] {
  const { width, height } = floor.venue.grid;

  for (let ty = 0; ty < height; ty++) {
    for (let tx = 0; tx < width; tx++) {
      const room = floor.roomAt({ x: tx + 0.5, y: ty + 0.5 });
      for (let y = 0; y < TILE_ART; y++) {
        for (let x = 0; x < TILE_ART; x++) {
          const color = room
            ? floorPixel(FLOOR_STYLES[room.id] ?? "wood", tx, ty, x, y)
            : hash(tx * TILE_ART + x, ty * TILE_ART + y) > 0.93
              ? OUTSIDE_SPECK
              : OUTSIDE;
          pixel(ctx, tx * TILE_ART + x, ty * TILE_ART + y, color);
        }
      }
    }
  }

  const passages = new Set(
    floor.venue.doors
      .filter((d) => d.to === REST_OF_MUSEUM)
      .map((d) => `${d.at.x},${d.at.y},${d.side}`),
  );
  const sides = [
    { side: "n", dx: 0, dy: -1 },
    { side: "e", dx: 1, dy: 0 },
    { side: "s", dx: 0, dy: 1 },
    { side: "w", dx: -1, dy: 0 },
  ] as const;

  for (let ty = 0; ty < height; ty++) {
    for (let tx = 0; tx < width; tx++) {
      if (!floor.roomAt({ x: tx + 0.5, y: ty + 0.5 })) continue;
      for (const { side, dx, dy } of sides) {
        const neighbour = { x: tx + dx, y: ty + dy };
        if (floor.passable({ x: tx, y: ty }, neighbour)) continue;
        if (passages.has(`${tx},${ty},${side}`)) continue;
        const outer = !floor.roomAt({ x: neighbour.x + 0.5, y: neighbour.y + 0.5 });
        const thickness = outer ? 2 : 1;
        const color = outer ? OUTER_WALL : WALL;
        const left = tx * TILE_ART;
        const top = ty * TILE_ART;
        if (side === "n") block(ctx, left, top, TILE_ART, thickness, color);
        if (side === "s") block(ctx, left, top + TILE_ART - thickness, TILE_ART, thickness, color);
        if (side === "w") block(ctx, left, top, thickness, TILE_ART, color);
        if (side === "e") block(ctx, left + TILE_ART - thickness, top, thickness, TILE_ART, color);
      }
    }
  }

  const dock = floor.venue.dock.at;
  block(ctx, dock.x * TILE_ART + 1, dock.y * TILE_ART + 1, 6, 6, "#2b3138");
  block(ctx, dock.x * TILE_ART + 2, dock.y * TILE_ART + 2, 4, 4, "#f0883e");
  block(ctx, dock.x * TILE_ART + 3, dock.y * TILE_ART + 3, 2, 2, "#2b3138");

  const hung: HungPainting[] = [];
  const byRoom = new Map<string, Artwork[]>();
  for (const artwork of artworks) {
    byRoom.set(artwork.roomId, [...(byRoom.get(artwork.roomId) ?? []), artwork]);
  }
  for (const [roomId, works] of byRoom) {
    const sorted = [...works].sort((a, b) => a.id - b.id);
    floor.wallSlots(roomId, sorted.length).forEach((slot, i) => {
      const artwork = sorted[i];
      if (!artwork) return;
      const r = paintingRect(slot.side, slot.tile.x, slot.tile.y);
      block(ctx, r.x, r.y, r.w, r.h, artwork.highlight ? "#d4a640" : "#5a3d24");
      const canvas = artwork.color
        ? `hsl(${artwork.color.h} ${artwork.color.s}% ${artwork.color.l}%)`
        : "#888";
      block(ctx, r.x + 1, r.y + 1, r.w - 2, r.h - 2, canvas);
      hung.push({
        artwork,
        leftPx: r.x * ART_PX,
        topPx: r.y * ART_PX,
        widthPx: r.w * ART_PX,
        heightPx: r.h * ART_PX,
      });
    });
  }
  return hung;
}

export const mapSize = (floor: Floor) => ({
  widthPx: floor.venue.grid.width * TILE_PX,
  heightPx: floor.venue.grid.height * TILE_PX,
});
