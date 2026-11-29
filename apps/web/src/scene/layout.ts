import { centerOf, type Exhibit, museum, type Point, type Side } from "@museum/venue";

export type Vec3 = readonly [number, number, number];

export const ROOM = { width: museum.grid.width, depth: museum.grid.height, height: 5 };
export const PAINTING_CENTER_Y = 2.25;

const MIN_PAINTING = 1.9;
const MAX_PAINTING = 3.4;
const WALL_GAP = 0.01;
const CAMERA_MARGIN = 0.35;

export function toWorld(point: Point): Vec3 {
  return [point.x - ROOM.width / 2, 0, point.y - ROOM.depth / 2];
}

const INWARD: Record<Side, Vec3> = {
  n: [0, 0, 1],
  s: [0, 0, -1],
  e: [-1, 0, 0],
  w: [1, 0, 0],
};

export interface WallFrame {
  readonly position: Vec3;
  readonly inward: Vec3;
  readonly right: Vec3;
  readonly rotationY: number;
}

export function wallFrame(side: Side, tile: Point, y = PAINTING_CENTER_Y): WallFrame {
  const [x, , z] = toWorld(centerOf(tile));
  const halfWidth = ROOM.width / 2 - WALL_GAP;
  const halfDepth = ROOM.depth / 2 - WALL_GAP;
  const inward = INWARD[side];
  const position: Vec3 =
    side === "n"
      ? [x, y, -halfDepth]
      : side === "s"
        ? [x, y, halfDepth]
        : side === "e"
          ? [halfWidth, y, z]
          : [-halfWidth, y, z];
  return {
    position,
    inward,
    right: [inward[2], 0, -inward[0]],
    rotationY: Math.atan2(inward[0], inward[2]),
  };
}

export function offset(frame: WallFrame, along: number, out: number, y: number): Vec3 {
  const [x, , z] = frame.position;
  return [
    x + frame.right[0] * along + frame.inward[0] * out,
    y,
    z + frame.right[2] * along + frame.inward[2] * out,
  ];
}

export interface Size {
  readonly width: number;
  readonly height: number;
}

export function realLongestMetres(dimensions: string | null): number | null {
  const match = dimensions?.match(/([\d.]+)\s*×\s*([\d.]+)\s*cm/);
  if (!match) return null;
  return Math.max(Number(match[1]), Number(match[2])) / 100;
}

export function paintingSize(aspect: number, longestMetres: number | null): Size {
  const longest = Math.min(MAX_PAINTING, Math.max(MIN_PAINTING, 1.5 + (longestMetres ?? 1) * 0.62));
  return aspect >= 1
    ? { width: longest, height: longest / aspect }
    : { width: longest * aspect, height: longest };
}

export function stageSpot(exhibit: Exhibit, paintingWidth: number): Vec3 {
  return offset(wallFrame(exhibit.wall, exhibit.at), paintingWidth / 2 + 0.75, 1.25, 0);
}

export interface Pose {
  readonly eye: Vec3;
  readonly look: Vec3;
}

export function insideRoom([x, y, z]: Vec3): Vec3 {
  const maxX = ROOM.width / 2 - CAMERA_MARGIN;
  const maxZ = ROOM.depth / 2 - CAMERA_MARGIN;
  return [Math.min(maxX, Math.max(-maxX, x)), y, Math.min(maxZ, Math.max(-maxZ, z))];
}

const SWING = 0.12;

export function keepClear(
  x: number,
  z: number,
  robotX: number,
  robotZ: number,
  clearance: number,
): readonly [number, number] {
  const gap = Math.hypot(x - robotX, z - robotZ);
  if (gap >= clearance) return [x, z];
  const angle = Math.atan2(z - robotZ, x - robotX) + SWING * (1 - gap / clearance);
  return [robotX + Math.cos(angle) * clearance, robotZ + Math.sin(angle) * clearance];
}

const HALF_FOV = (25 * Math.PI) / 180;
const USABLE_WIDTH = 0.62;
const USABLE_HEIGHT = 0.8;

export function showcasePose(exhibit: Exhibit, aspect: number, painting: Size): Pose {
  const frame = wallFrame(exhibit.wall, exhibit.at);
  const left = -painting.width / 2 - 0.3;
  const right = painting.width / 2 + 1.3;
  const centre = (left + right) / 2;
  const halfWidth = (right - left) / 2;
  const halfHeight = painting.height / 2 + 0.6;
  const tan = Math.tan(HALF_FOV);
  const distance = Math.max(
    halfWidth / (tan * aspect * USABLE_WIDTH),
    halfHeight / (tan * USABLE_HEIGHT),
  );
  const look = centre + halfWidth * 0.22;
  return {
    eye: insideRoom(offset(frame, look, distance, 1.8)),
    look: offset(frame, look, 0, 1.6),
  };
}

export function followPose(robot: Vec3, heading: number): Pose {
  const forward = [Math.sin(heading), Math.cos(heading)] as const;
  const eye = insideRoom([robot[0] - forward[0] * 3.8, 2.5, robot[2] - forward[1] * 3.8]);
  const gap = Math.hypot(eye[0] - robot[0], eye[2] - robot[2]);
  const lift = Math.max(0, 2.4 - gap) * 0.7;
  return {
    eye: [eye[0], eye[1] + lift, eye[2]],
    look: [robot[0] + forward[0] * 1.4, 1.05, robot[2] + forward[1] * 1.4],
  };
}

export function restingPose(robot: Vec3): Pose {
  const length = Math.hypot(robot[0], robot[2]) || 1;
  return {
    eye: insideRoom([
      robot[0] - (robot[0] / length) * 4.6,
      2.4,
      robot[2] - (robot[2] / length) * 4.6 + (length < 1 ? 4.6 : 0),
    ]),
    look: [robot[0], 1.05, robot[2]],
  };
}
