import type { RobotCommand, RobotState, RobotTelemetry } from "@museum/protocol";
import { centerOf, type Floor, type Point } from "@museum/venue";
import { DOCK_ROOM, RobotBody, TILES_PER_STEP } from "../world/robots.ts";
import type { WorldRobot } from "../world/world.ts";

export const MAX_STEP_JUMP = 5000;

export class WokwiRobot implements WorldRobot {
  readonly id: string;
  readonly runtime = "wokwi" as const;
  readonly body: RobotBody;
  private readonly floor: Floor;
  private lastSteps: number | null = null;
  private currentState: RobotState | "offline" = "offline";

  constructor(id: string, floor: Floor) {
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

  state(): string {
    return this.currentState;
  }

  target(): string | null {
    return this.body.moving ? this.body.target : null;
  }

  observeCommand(command: RobotCommand): void {
    if (command.action === "move-to") this.body.route(this.floor, command.target);
    if (command.action === "dock") this.body.route(this.floor, DOCK_ROOM);
  }

  observeTelemetry(telemetry: RobotTelemetry): void {
    this.currentState = telemetry.state;
    const steps = telemetry.odometry.leftSteps;
    const moved = this.lastSteps === null ? 0 : steps - this.lastSteps;
    this.lastSteps = steps;
    if (moved > 0 && moved < MAX_STEP_JUMP) this.body.advance(moved * TILES_PER_STEP);
  }

  observeStatus(online: boolean): void {
    if (!online) this.currentState = "offline";
    if (!online) this.lastSteps = null;
  }

  beacons(): Record<string, number> {
    return this.floor.beaconRssi(this.body.position);
  }
}
