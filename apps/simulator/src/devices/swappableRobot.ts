import type { RobotCommand, RobotTelemetry } from "@museum/protocol";
import type { Floor, Point } from "@museum/venue";
import type { WorldRobot } from "../world/world.ts";
import type { RobotTwin } from "./twins.ts";
import { WokwiRobot } from "./wokwiRobot.ts";

export interface TwinSeat {
  readonly twin: RobotTwin;
  release(): Promise<void>;
  close(): Promise<void>;
}

export interface SwappableOptions {
  readonly id: string;
  readonly floor: Floor;
  readonly speedup: number;
  openTwin(): Promise<TwinSeat>;
  onSwitch?(runtime: "twin" | "wokwi"): void;
  onError?(error: unknown): void;
}

export const isBoardFirmware = (firmware: string | undefined) =>
  firmware !== undefined && !firmware.startsWith("twin");

export class SwappableRobot implements WorldRobot {
  readonly id: string;
  private readonly options: SwappableOptions;
  private seat: TwinSeat | null = null;
  private board: WokwiRobot | null = null;
  private last: Point;
  private switching: Promise<void> = Promise.resolve();

  constructor(options: SwappableOptions) {
    this.options = options;
    this.id = options.id;
    this.last = options.floor.place(options.floor.venue.dock.id);
  }

  get runtime(): "twin" | "wokwi" {
    return this.board ? "wokwi" : "twin";
  }

  get hardware(): WokwiRobot | null {
    return this.board;
  }

  position(): Point {
    return this.board?.position() ?? this.seat?.twin.robot.body.position ?? this.last;
  }

  next(): Point | null {
    return this.board?.next() ?? this.seat?.twin.robot.body.path[0] ?? null;
  }

  state(): string {
    return this.board?.state() ?? this.seat?.twin.robot.state ?? "offline";
  }

  target(): string | null {
    if (this.board) return this.board.target();
    const body = this.seat?.twin.robot.body;
    return body?.moving ? body.target : null;
  }

  tick(seconds: number, nowMs: number): void {
    this.seat?.twin.tick(seconds, nowMs);
  }

  glide(seconds: number): void {
    this.board?.glide(seconds);
  }

  observeCommand(command: RobotCommand): void {
    this.board?.observeCommand(command);
  }

  observeTelemetry(telemetry: RobotTelemetry): void {
    this.board?.observeTelemetry(telemetry);
  }

  observeStatus(online: boolean, firmware?: string): Promise<void> {
    if (online && isBoardFirmware(firmware)) return this.queue(() => this.useBoard());
    if (!online) return this.queue(() => this.boardLeft());
    return this.switching;
  }

  start(): Promise<void> {
    return this.queue(async () => {
      if (!this.board && !this.seat) await this.useTwin();
    });
  }

  async close(): Promise<void> {
    await this.switching;
    await this.seat?.close();
    this.seat = null;
  }

  private queue(work: () => Promise<void>): Promise<void> {
    this.switching = this.switching
      .then(work)
      .catch((error: unknown) => this.options.onError?.(error));
    return this.switching;
  }

  private async useBoard(): Promise<void> {
    if (this.board) {
      this.board.observeStatus(true);
      return;
    }
    const here = this.position();
    const seat = this.seat;
    this.seat = null;
    this.board = new WokwiRobot(this.id, this.options.floor, this.options.speedup);
    this.board.body.position = here;
    this.board.markOnline();
    this.options.onSwitch?.("wokwi");
    await seat?.release();
  }

  private async boardLeft(): Promise<void> {
    if (!this.board) return;
    this.last = this.board.position();
    this.board = null;
    await this.useTwin();
    this.options.onSwitch?.("twin");
  }

  private async useTwin(): Promise<void> {
    const seat = await this.options.openTwin();
    seat.twin.robot.body.position = this.last;
    this.seat = seat;
  }
}
