import type { RobotRoute, RobotSonar, RobotState, RobotTelemetry } from "@museum/protocol";
import { centerOf, distance, type Floor, nearestAhead, type Point } from "@museum/venue";
import { TILES_PER_STEP } from "../world/robots.ts";
import {
  movePose,
  type Plan,
  type Pose,
  planRoute,
  START_HEADING,
  wheelMotion,
} from "../world/steering.ts";
import type { WorldRobot } from "../world/world.ts";

export const MAX_STEP_JUMP = 20_000;
export const FIRST_REPORT_S = 1.5;
export const SHORTEST_REPORT_S = 0.5;
export const LONGEST_REPORT_S = 6;
export const GLIDE_STRETCH = 1.15;
export const YIELD_WITHIN_CM = 75;
export const YIELD_AFTER_S = 2;
export const MIN_ECHO_CM = 20;
export const BOARD_RANGE_M = 4;
export const BOARD_LANE_M = 0.7;
const TURN_COST_M = 0.5;
const REACHED_M = 0.2;
const SETTLED = 0.005;

interface Motion {
  metres: number;
  turn: number;
}

const cost = (motion: Motion) => Math.abs(motion.metres) + Math.abs(motion.turn) * TURN_COST_M;

export class WokwiRobot implements WorldRobot {
  readonly id: string;
  readonly runtime = "wokwi" as const;
  travelled = 0;
  private readonly floor: Floor;
  private readonly scale: number;
  private shown: Pose;
  private reported: Pose;
  private queue: Motion[] = [];
  private pace = 0;
  private sinceReportS = FIRST_REPORT_S;
  private lastSteps: { left: number; right: number } | null = null;
  private currentState: RobotState | "offline" = "offline";
  private route: (Plan & { commandId: string }) | null = null;
  private ahead: Point[] = [];
  private goal: string | null = null;
  private obstacleCm: number | null = null;
  private blockedS = 0;

  constructor(id: string, floor: Floor, scale = 1) {
    this.id = id;
    this.floor = floor;
    this.scale = scale;
    this.shown = { ...centerOf(floor.venue.dock.at), heading: START_HEADING };
    this.reported = this.shown;
  }

  get online(): boolean {
    return this.currentState !== "offline";
  }

  place(point: Point, heading = this.shown.heading): void {
    this.shown = { x: point.x, y: point.y, heading };
    this.reported = this.shown;
    this.queue = [];
  }

  position(): Point {
    return { x: this.shown.x, y: this.shown.y };
  }

  facing(): number {
    return this.shown.heading;
  }

  markOnline(): void {
    this.currentState = "idle";
  }

  next(): Point | null {
    return this.blockedS >= YIELD_AFTER_S ? (this.ahead[0] ?? null) : null;
  }

  reportedAt(): Point {
    return { x: this.reported.x, y: this.reported.y };
  }

  waiting(): boolean {
    return (
      this.currentState === "moving" &&
      this.queue.length === 0 &&
      this.obstacleCm !== null &&
      this.obstacleCm < YIELD_WITHIN_CM
    );
  }

  state(): string {
    return this.online && this.queue.length > 0 ? "moving" : this.currentState;
  }

  target(): string | null {
    return this.state() === "moving" || this.state() === "paused" ? this.goal : null;
  }

  aheadCm(people: readonly Point[]): number | null {
    const next = this.ahead[0];
    if (!next || this.currentState !== "moving") return null;
    const metres = nearestAhead(this.reported, next, people, BOARD_RANGE_M, BOARD_LANE_M);
    return metres === null ? null : Math.max(MIN_ECHO_CM, Math.round(metres * 100));
  }

  sonar(people: readonly Point[]): Omit<RobotSonar, "ts"> | null {
    const steps = this.lastSteps;
    if (!this.ahead[0] || this.currentState !== "moving" || !steps) return null;
    return {
      aheadCm: this.aheadCm(people) ?? BOARD_RANGE_M * 100,
      atSteps: Math.round((steps.left + steps.right) / 2),
      cmPerStep: TILES_PER_STEP * this.scale * 100,
    };
  }

  sensorCm(): number | null {
    return this.currentState === "offline" ? null : this.obstacleCm;
  }

  glide(seconds: number): void {
    this.sinceReportS += seconds;
    const blocked =
      this.currentState === "moving" &&
      this.obstacleCm !== null &&
      this.obstacleCm < YIELD_WITHIN_CM;
    this.blockedS = blocked ? this.blockedS + seconds : 0;

    let budget = this.pace * seconds;
    while (budget > 0) {
      const motion = this.queue[0];
      if (!motion) return;
      const size = cost(motion);
      const share = size <= budget + SETTLED ? 1 : budget / size;
      const metres = motion.metres * share;
      const turn = motion.turn * share;
      this.shown = movePose(this.shown, metres, turn);
      this.travelled += Math.abs(metres);
      budget -= size * share;
      if (share === 1) this.queue.shift();
      else {
        motion.metres -= metres;
        motion.turn -= turn;
      }
    }
  }

  observeTelemetry(telemetry: RobotTelemetry): RobotRoute | null {
    this.currentState = telemetry.state;
    this.obstacleCm = telemetry.obstacleCm;
    this.followWheels(telemetry.odometry.leftSteps, telemetry.odometry.rightSteps);
    return telemetry.awaiting ? this.routeFor(telemetry.awaiting) : null;
  }

  observeStatus(online: boolean): void {
    if (online) {
      if (this.currentState === "offline") this.markOnline();
      return;
    }
    this.currentState = "offline";
    this.lastSteps = null;
    this.route = null;
    this.ahead = [];
    this.place(this.shown);
  }

  beacons(): Record<string, number> {
    return this.floor.beaconRssi(this.position());
  }

  private followWheels(left: number, right: number): void {
    const last = this.lastSteps;
    this.lastSteps = { left, right };
    if (!last) return;
    const dl = left - last.left;
    const dr = right - last.right;
    if (dl === 0 && dr === 0) return;
    if (Math.abs(dl) >= MAX_STEP_JUMP || Math.abs(dr) >= MAX_STEP_JUMP) return;
    const motion = wheelMotion(dl, dr, this.scale);
    this.reported = movePose(this.reported, motion.metres, motion.turn);
    this.queue.push(motion);
    const interval = Math.min(LONGEST_REPORT_S, Math.max(SHORTEST_REPORT_S, this.sinceReportS));
    this.sinceReportS = 0;
    this.pace = this.queue.reduce((sum, m) => sum + cost(m), 0) / (interval * GLIDE_STRETCH);
    while (this.ahead[0] && distance(this.reported, this.ahead[0]) <= REACHED_M) this.ahead.shift();
  }

  private routeFor(awaiting: { commandId: string; target: string }): RobotRoute | null {
    if (this.route?.commandId !== awaiting.commandId) {
      const plan = planRoute(this.floor, this.reported, awaiting.target, this.scale);
      if (!plan) return null;
      this.route = { ...plan, commandId: awaiting.commandId };
      this.goal = awaiting.target;
      this.ahead = [...plan.points];
    }
    return { ts: Date.now(), commandId: this.route.commandId, legs: this.route.legs };
  }
}
