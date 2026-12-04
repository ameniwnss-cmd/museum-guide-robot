import { MAX_ROUTE_LEGS, type RobotRoute } from "@museum/protocol";
import { distance, type Floor, type Point, tileOf } from "@museum/venue";
import { TILES_PER_STEP } from "./robots.ts";

export const TRACK_WIDTH_M = 0.35;
export const START_HEADING = -Math.PI / 2;
export const BODY_RADIUS_M = 0.3;
const SAMPLE_M = 0.1;
const SAME_SPOT_M = 0.02;

export interface Pose extends Point {
  readonly heading: number;
}

export type Leg = RobotRoute["legs"][number];

export interface Plan {
  readonly legs: Leg[];
  readonly points: Point[];
}

export const wrapAngle = (angle: number) => Math.atan2(Math.sin(angle), Math.cos(angle));

export function wheelMotion(left: number, right: number, scale: number) {
  return {
    metres: ((left + right) / 2) * TILES_PER_STEP * scale,
    turn: ((left - right) * TILES_PER_STEP * scale) / TRACK_WIDTH_M,
  };
}

export function movePose(pose: Pose, metres: number, turn: number): Pose {
  const middle = pose.heading + turn / 2;
  return {
    x: pose.x + metres * Math.cos(middle),
    y: pose.y + metres * Math.sin(middle),
    heading: wrapAngle(pose.heading + turn),
  };
}

const turnStepsFor = (angle: number, scale: number) =>
  Math.round((angle * TRACK_WIDTH_M) / (2 * TILES_PER_STEP * scale));

function clearLine(floor: Floor, from: Point, to: Point): boolean {
  const length = distance(from, to);
  const samples = Math.ceil(length / SAMPLE_M);
  const sideX = (-(to.y - from.y) / (length || 1)) * BODY_RADIUS_M;
  const sideY = ((to.x - from.x) / (length || 1)) * BODY_RADIUS_M;
  for (let i = 0; i <= samples; i++) {
    const t = samples === 0 ? 0 : i / samples;
    const x = from.x + (to.x - from.x) * t;
    const y = from.y + (to.y - from.y) * t;
    for (const side of [-1, 0, 1]) {
      const spot = { x: x + sideX * side, y: y + sideY * side };
      if (!floor.roomAt(spot) || floor.blocked(tileOf(spot))) return false;
    }
  }
  return true;
}

export function straighten(floor: Floor, from: Point, path: readonly Point[]): Point[] {
  const points: Point[] = [];
  let anchor = from;
  let index = 0;
  while (index < path.length) {
    let reach = path.length - 1;
    while (reach > index && !clearLine(floor, anchor, path[reach] as Point)) reach--;
    anchor = path[reach] as Point;
    points.push(anchor);
    index = reach + 1;
  }
  return points;
}

export function planRoute(floor: Floor, from: Pose, target: string, scale: number): Plan | null {
  if (!floor.isPlace(target)) return null;
  const path = floor.findPath(from, floor.place(target));
  if (!path) return null;
  const legs: Leg[] = [];
  const points: Point[] = [];
  let pose = from;
  for (const point of straighten(floor, from, path).slice(0, MAX_ROUTE_LEGS)) {
    if (distance(pose, point) < SAME_SPOT_M) continue;
    const bearing = Math.atan2(point.y - pose.y, point.x - pose.x);
    const turn = turnStepsFor(wrapAngle(bearing - pose.heading), scale);
    pose = movePose(pose, 0, wheelMotion(turn, -turn, scale).turn);
    const drive = Math.round(distance(pose, point) / (TILES_PER_STEP * scale));
    pose = movePose(pose, wheelMotion(drive, drive, scale).metres, 0);
    legs.push([turn, drive]);
    points.push({ x: pose.x, y: pose.y });
  }
  return { legs, points };
}
