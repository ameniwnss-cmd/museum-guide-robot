import type { RobotCommand, RobotState, RobotTelemetry } from "@museum/protocol";
import { centerOf, distance, type Floor, type Point } from "@museum/venue";
import { RobotBody, TILES_PER_STEP } from "../world/robots.ts";
import type { WorldRobot } from "../world/world.ts";

export const MAX_STEP_JUMP = 20_000;
export const FIRST_REPORT_S = 1.5;
export const LONGEST_REPORT_S = 6;
export const GLIDE_STRETCH = 1.15;
export const FINISH_WITHIN_M = 1.5;
const SETTLED_M = 0.01;

export class WokwiRobot implements WorldRobot {
  readonly id: string;
  readonly runtime = "wokwi" as const;
  readonly body: RobotBody;
  private readonly floor: Floor;
  private lastSteps: number | null = null;
  private currentState: RobotState | "offline" = "offline";
  private owed = 0;
  private pace = 0;
  private sinceReportS = FIRST_REPORT_S;
  private readonly scale: number;

  constructor(id: string, floor: Floor, scale = 1) {
    this.scale = scale;
    this.id = id;
    this.floor = floor;
    this.body = new RobotBody(centerOf(floor.venue.dock.at));
  }

  get online(): boolean {
    return this.currentState !== "offline";
  }

  position(): Point {
    return this.body.position;
  }

  markOnline(): void {
    this.currentState = "idle";
  }

  next(): Point | null {
    return this.body.path[0] ?? null;
  }

  state(): string {
    return this.online && this.owed > SETTLED_M ? "moving" : this.currentState;
  }

  glide(seconds: number): void {
    this.sinceReportS += seconds;
    if (this.owed <= 0) return;
    const step = Math.min(this.owed, this.pace * seconds);
    this.body.advance(step);
    this.owed = this.body.moving ? this.owed - step : 0;
  }

  target(): string | null {
    return this.body.moving ? this.body.target : null;
  }

  observeCommand(command: RobotCommand): void {
    if (command.action === "move-to" || command.action === "dock") this.owed = 0;
    if (command.action === "move-to") this.body.route(this.floor, command.target);
    if (command.action === "dock") this.body.route(this.floor, this.floor.venue.dock.id);
  }

  observeTelemetry(telemetry: RobotTelemetry): void {
    this.currentState = telemetry.state;
    const steps = telemetry.odometry.leftSteps;
    const moved = this.lastSteps === null ? 0 : steps - this.lastSteps;
    this.lastSteps = steps;
    if (moved > 0 && moved < MAX_STEP_JUMP) this.owe(moved * TILES_PER_STEP * this.scale);
    else if (telemetry.state !== "moving" && this.body.moving) {
      const left = this.remaining();
      if (left <= FINISH_WITHIN_M && this.owed < left) this.owe(left - this.owed);
    }
  }

  private owe(metres: number): void {
    const interval = Math.min(LONGEST_REPORT_S, Math.max(FIRST_REPORT_S, this.sinceReportS));
    this.sinceReportS = 0;
    this.owed += metres;
    this.pace = this.owed / (interval * GLIDE_STRETCH);
  }

  private remaining(): number {
    let here = this.body.position;
    let total = 0;
    for (const next of this.body.path) {
      total += distance(here, next);
      here = next;
    }
    return total;
  }

  observeStatus(online: boolean): void {
    if (online && this.currentState === "offline") this.markOnline();
    if (!online) this.currentState = "offline";
    if (!online) this.lastSteps = null;
    if (!online) this.owed = 0;
  }

  beacons(): Record<string, number> {
    return this.floor.beaconRssi(this.body.position);
  }
}
