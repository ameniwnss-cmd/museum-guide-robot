import type {
  Alert,
  AlertKind,
  CommandRecord,
  CommandRequest,
  DeviceView,
  LiveMessage,
} from "@museum/api-contract";
import { capacityFor } from "@museum/api-contract";
import type { Venue } from "@museum/venue";
import type { OperationsEvent } from "../operations.ts";
import type { Clock } from "../tour/director.ts";
import { LINES, workName } from "./lines.ts";

export const RUSH_SPEED_MPS = 2;
export const WALK_SPEED_MPS = 1.6;
export const WORK_PAUSE_MS = 5000;
export const STEP_BACK_PAUSE_MS = 7000;
export const TRIP_LIMIT_MS = 120_000;
export const RETRY_MS = 15_000;
export const MAX_ATTEMPTS = 3;
export const REPEAT_FULL_MS = 45_000;
export const RELEASE_MS = 8000;

export type JobKind = "touch" | "light" | "climate";

const PRIORITY: Readonly<Record<JobKind, number>> = { touch: 0, light: 1, climate: 2 };
const ASSIST = { light: "blinds", climate: "climate" } as const;
const STATION = { light: "blinds-switch", climate: "climate-unit" } as const;

const JOB_FOR: Partial<Record<AlertKind, JobKind>> = {
  "hvac-failure": "climate",
  temperature: "climate",
  humidity: "climate",
  light: "light",
  vibration: "touch",
};

export interface Job {
  readonly kind: JobKind;
  readonly key: string;
  readonly alertId: number;
  readonly target: string;
  readonly nodeId: string;
  readonly roomId: string;
}

type Phase = "away" | "to-post" | "at-post" | "to-job" | "working";

export interface UsherDependencies {
  venue: Venue;
  clock: Clock;
  robotId: string;
  postId: string;
  devices(): DeviceView[];
  openAlerts(): readonly Alert[];
  issueCommand(deviceId: string, request: CommandRequest): Promise<CommandRecord>;
  emit(message: LiveMessage): void;
  onError?(error: unknown): void;
}

export interface UsherStatus {
  readonly phase: Phase;
  readonly job: Job | null;
  readonly waiting: number;
}

const SCREEN = {
  full: "ROOM FULL - WAIT",
  open: "WELCOME!",
  climate: "CLIMATE UNIT NEEDED",
  light: "CLOSING BLINDS",
  touch: "PLEASE DO NOT TOUCH",
} as const;

type RoomNode = Extract<DeviceView, { kind: "room" }>;

export class Usher {
  private readonly deps: UsherDependencies;
  private readonly alerts = new Map<number, Alert>();
  private readonly announced = new Set<number>();
  private readonly attempts = new Map<string, { count: number; atMs: number }>();
  private phase: Phase = "away";
  private job: Job | null = null;
  private timer: (() => void) | null = null;
  private roomFull = false;
  private group = 0;
  private queue = 0;
  private fullSaidMs = Number.NEGATIVE_INFINITY;
  private approaching = false;
  private inside = 0;
  private readonly engaged = new Map<string, { kind: "light" | "climate"; roomId: string }>();
  private readonly covered = new Set<string>();
  private releaseTimer: (() => void) | null = null;

  constructor(deps: UsherDependencies) {
    this.deps = deps;
    for (const alert of deps.openAlerts()) this.alerts.set(alert.id, alert);
  }

  status(): UsherStatus {
    return { phase: this.phase, job: this.job, waiting: this.candidates().length };
  }

  observe(event: OperationsEvent): void {
    if (event.type === "alert") this.alert(event.alert);
    else if (event.type === "robot-event" && event.robotId === this.deps.robotId) {
      if (event.event.type === "arrived") this.arrived(event.event.target);
    } else if (event.type === "device" && event.device.id === this.deps.robotId) {
      this.robotChanged(event.device);
    } else if (event.type === "device" && event.device.kind === "room") {
      this.roomChanged(event.device);
    }
  }

  private robot() {
    const robot = this.deps.devices().find((d) => d.id === this.deps.robotId);
    return robot?.kind === "robot" ? robot : null;
  }

  private node(roomId: string): RoomNode | undefined {
    const nodes = this.deps
      .devices()
      .filter(
        (d): d is RoomNode =>
          d.kind === "room" && d.roomId === roomId && d.connectivity === "online",
      );
    return nodes.find((d) => d.runtime === "wokwi") ?? nodes[0];
  }

  private capacity(roomId: string): number {
    const capacity = this.deps.venue.rooms.find((r) => r.id === roomId)?.capacity ?? 0;
    const node = this.node(roomId);
    return node ? capacityFor(node, capacity) : capacity;
  }

  private robotChanged(device: DeviceView): void {
    if (device.kind !== "robot") return;
    if (device.connectivity !== "online") {
      this.setTimer(null);
      this.job = null;
      this.phase = "away";
      return;
    }
    const strayed =
      this.phase === "at-post" &&
      device.telemetry?.state === "idle" &&
      device.place !== this.deps.postId;
    if (strayed) this.phase = "away";
    this.plan();
  }

  private alert(alert: Alert): void {
    if (alert.resolvedMs !== null) {
      this.alerts.delete(alert.id);
      this.scheduleRelease();
      return;
    }
    this.alerts.set(alert.id, alert);
    const job = this.jobFor(alert);
    if (job?.kind === "climate") this.reportCovered(alert, job.roomId);
    if (job?.kind === "touch" && this.robot()?.connectivity === "online") this.announce(job);
    this.plan();
  }

  private jobFor(alert: Alert): Job | null {
    const kind = JOB_FOR[alert.kind];
    if (!kind || alert.severity === "info") return null;
    const node = this.deps.venue.devices.find((d) => d.id === alert.deviceId);
    if (!node || node.kind === "robot") return null;
    const common = { kind, alertId: alert.id, nodeId: node.id, roomId: node.roomId };
    if (kind !== "touch") {
      return { ...common, key: `${kind}:${node.roomId}`, target: STATION[kind] };
    }
    if (node.kind !== "artwork") return null;
    return { ...common, key: `touch:${node.exhibitId}`, target: node.exhibitId };
  }

  private handled(job: Job): boolean {
    if (job.kind !== "touch" && this.node(job.roomId)?.telemetry?.assist?.[ASSIST[job.kind]]) {
      return true;
    }
    const tried = this.attempts.get(this.attemptKey(job));
    if (!tried) return false;
    return tried.count >= MAX_ATTEMPTS || this.deps.clock.now() - tried.atMs < RETRY_MS;
  }

  private attemptKey(job: Job): string {
    return job.kind === "touch" ? `${job.key}:${job.alertId}` : job.key;
  }

  private candidates(): Job[] {
    const jobs = new Map<string, Job>();
    for (const alert of this.alerts.values()) {
      const job = this.jobFor(alert);
      if (!job || job.key === this.job?.key || jobs.has(job.key) || this.handled(job)) continue;
      jobs.set(job.key, job);
    }
    return [...jobs.values()].sort((a, b) => PRIORITY[a.kind] - PRIORITY[b.kind]);
  }

  private reportCovered(alert: Alert, roomId: string): void {
    const key = `${roomId}:${alert.kind}`;
    if (this.covered.has(key) || this.robot()?.connectivity !== "online") return;
    if (!this.node(roomId)?.telemetry?.assist?.climate) return;
    this.covered.add(key);
    this.say(LINES.climateAlready);
  }

  private markCovered(roomId: string): void {
    for (const alert of this.alerts.values()) {
      const job = this.jobFor(alert);
      if (job?.kind === "climate" && job.roomId === roomId) {
        this.covered.add(`${roomId}:${alert.kind}`);
      }
    }
  }

  private plan(): void {
    if (this.robot()?.connectivity !== "online" || this.phase === "working") return;
    const next = this.candidates()[0];
    const urgent = next?.kind === "touch";
    if (this.phase === "to-job") {
      if (next && urgent && this.job?.kind !== "touch") this.start(next);
      return;
    }
    if (next) this.start(next);
    else if (this.phase === "away") this.goToPost();
  }

  private announce(job: Job): void {
    if (this.announced.has(job.alertId)) return;
    this.announced.add(job.alertId);
    if (job.kind === "touch") {
      this.say(LINES.touchGo(workName(this.deps.venue, job.target)), true);
    } else this.say(job.kind === "light" ? LINES.lightGo : LINES.climateGo);
  }

  private start(job: Job): void {
    this.job = job;
    this.phase = "to-job";
    this.announce(job);
    this.command({ action: "set-speed", metresPerSecond: RUSH_SPEED_MPS });
    this.command({ action: "move-to", target: job.target });
    this.command({ action: "show-message", text: SCREEN[job.kind] });
    this.setTimer(TRIP_LIMIT_MS, () => this.arrived(job.target));
  }

  private goToPost(): void {
    this.job = null;
    this.phase = "to-post";
    this.command({ action: "set-speed", metresPerSecond: WALK_SPEED_MPS });
    this.command({ action: "move-to", target: this.deps.postId });
    this.showDoor();
    this.setTimer(TRIP_LIMIT_MS, () => this.goToPost());
  }

  private showDoor(): void {
    this.command({ action: "show-message", text: this.roomFull ? SCREEN.full : SCREEN.open });
  }

  private arrived(target: string): void {
    if (this.phase === "to-post" && target === this.deps.postId) {
      this.setTimer(null);
      this.phase = "at-post";
      if (this.group > 0) this.checkIn();
      else {
        this.showDoor();
        if (this.roomFull && (this.queue > 0 || this.approaching)) this.refuse();
      }
      this.plan();
      return;
    }
    const job = this.job;
    if (this.phase !== "to-job" || !job || target !== job.target) return;
    this.phase = "working";
    if (job.kind === "touch") {
      this.say(LINES.touch(workName(this.deps.venue, job.target)), true);
      this.setTimer(STEP_BACK_PAUSE_MS, () => {
        this.command({ action: "silence-alarm" }, job.nodeId);
        this.say(LINES.thanks);
        this.finish(job);
      });
      return;
    }
    this.say(LINES[job.kind]);
    if (job.kind === "climate") this.markCovered(job.roomId);
    this.assist(job.roomId, ASSIST[job.kind], true);
    if (this.sensedByHardware(job.nodeId)) {
      this.engaged.set(job.key, { kind: job.kind, roomId: job.roomId });
      this.scheduleRelease();
    }
    this.setTimer(WORK_PAUSE_MS, () => this.finish(job));
  }

  private assist(roomId: string, mode: "climate" | "blinds", on: boolean): void {
    for (const device of this.deps.devices()) {
      if (device.kind !== "room" || device.roomId !== roomId) continue;
      if (device.connectivity !== "online") continue;
      this.command({ action: "set-assist", mode, on }, device.id);
    }
  }

  private sensedByHardware(nodeId: string): boolean {
    return this.deps.devices().find((d) => d.id === nodeId)?.runtime === "wokwi";
  }

  private stillNeeded(kind: JobKind, roomId: string): boolean {
    return [...this.alerts.values()].some(
      (alert) => JOB_FOR[alert.kind] === kind && alert.roomId === roomId,
    );
  }

  private scheduleRelease(): void {
    if (this.engaged.size === 0) return;
    this.releaseTimer?.();
    this.releaseTimer = this.deps.clock.after(RELEASE_MS, () => {
      for (const [key, { kind, roomId }] of this.engaged) {
        if (this.stillNeeded(kind, roomId)) continue;
        this.engaged.delete(key);
        this.attempts.delete(key);
        this.assist(roomId, ASSIST[kind], false);
      }
    });
  }

  private finish(job: Job): void {
    const key = this.attemptKey(job);
    const count = (this.attempts.get(key)?.count ?? 0) + 1;
    this.attempts.set(key, { count, atMs: this.deps.clock.now() });
    this.setTimer(null);
    this.job = null;
    this.phase = "away";
    this.plan();
  }

  private roomChanged(device: RoomNode): void {
    if (!device.telemetry || device.connectivity !== "online") return;
    const node = this.node(device.roomId);
    if (node && node.id !== device.id) return;
    const { visitors, group = 0, waiting, assist } = device.telemetry;
    for (const kind of ["light", "climate"] as const) {
      if (assist?.[ASSIST[kind]]) this.attempts.delete(`${kind}:${device.roomId}`);
    }
    if (assist && !assist.climate) this.forgetCovered(device.roomId);
    const capacity = this.capacity(device.roomId);
    const full = capacity > 0 && visitors >= capacity;
    const watched = device.telemetry.approaching;
    const arriving = watched === true && !this.approaching;
    this.approaching = watched === true;
    const overfilled = visitors > capacity && visitors > this.inside;
    this.inside = visitors;
    const changed = full !== this.roomFull;
    const grown = waiting !== undefined && waiting > this.queue;
    const groupGrew = group > this.group;
    const groupLeft = this.group > 0 && group === 0;
    this.roomFull = full;
    this.queue = waiting ?? 0;
    this.group = group;
    if (this.phase === "at-post") {
      if (groupGrew) this.checkIn();
      else if (group === 0) {
        if (changed || groupLeft) this.showDoor();
        if (watched !== undefined) {
          if (arriving || overfilled) this.greet(full);
        } else if (full && ((changed && waiting === undefined) || grown)) this.refuse();
        else if (changed && !full) this.say(LINES.welcome);
      }
    }
    this.plan();
  }

  private forgetCovered(roomId: string): void {
    if (this.phase === "working" && this.job?.kind === "climate") return;
    for (const key of this.covered) {
      if (key.startsWith(`${roomId}:`)) this.covered.delete(key);
    }
  }

  private greet(full: boolean): void {
    this.showDoor();
    this.say(full ? LINES.full : LINES.welcome);
  }

  private checkIn(): void {
    const post = this.deps.venue.stations.find((s) => s.id === this.deps.postId);
    const room = this.deps.venue.rooms.find((r) => r.id === post?.roomId);
    const visitors = room ? (this.node(room.id)?.telemetry?.visitors ?? 0) : 0;
    const space = Math.max(0, (room ? this.capacity(room.id) : 0) - visitors);
    this.command({
      action: "show-message",
      text: space === 0 ? SCREEN.full : `GROUP OF ${this.group} - SPACE FOR ${space}`,
    });
    if (space >= this.group) this.say(LINES.groupWelcome);
    else {
      this.fullSaidMs = this.deps.clock.now();
      this.say(space > 0 ? LINES.groupSplit : LINES.full);
    }
  }

  private refuse(): void {
    const now = this.deps.clock.now();
    if (now - this.fullSaidMs < REPEAT_FULL_MS) return;
    this.fullSaidMs = now;
    this.say(LINES.full);
  }

  private setTimer(ms: number | null, run: () => void = () => {}): void {
    this.timer?.();
    this.timer = ms === null ? null : this.deps.clock.after(ms, run);
  }

  private say(text: string, urgent = false): void {
    this.deps.emit({
      type: "voice",
      robotId: this.deps.robotId,
      text,
      atMs: this.deps.clock.now(),
      urgent,
    });
  }

  private command(request: CommandRequest, deviceId = this.deps.robotId): void {
    this.deps.issueCommand(deviceId, request).catch((error: unknown) => this.deps.onError?.(error));
  }
}
