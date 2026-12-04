import type {
  CommandRecord,
  CommandRequest,
  DeviceView,
  LiveMessage,
  SpeechKind,
  TourAction,
  TourPhase,
  TourPlan,
  TourState,
  TourStop,
  TraceStep,
  VisitorProfile,
} from "@museum/api-contract";
import type { Expression } from "@museum/protocol";
import type { Venue } from "@museum/venue";
import { estimateMinutes, stopMinutes, stopsThatFit, talkWords } from "../agent/tour.ts";
import type { OperationsEvent } from "../operations.ts";

export { estimateMinutes };

export const QUIET_MS = 12_000;
export const MS_PER_WORD = 400;
export const SPEECH_PADDING_MS = 1200;
export const MAX_QUIET_PROMPTS = 1;
export const COME_BACK_MINUTES = 15;
export const BRIEF_SHARE = 0.5;
export const SHORT_TOUR_MINUTES = 5;
export const SHORT_QUIET_MS = 5000;
export const EXPRESS_PAUSE_MS = 500;
export const AFTER_QUESTION_MS = 3500;
export const VOICE_GRACE_MS = 15_000;
export const WRITING_LIMIT_MS = 6000;
export const NORMAL_SPEED_MPS = 1;

export interface Clock {
  now(): number;
  after(ms: number, run: () => void): () => void;
}

export const systemClock: Clock = {
  now: Date.now,
  after(ms, run) {
    const timer = setTimeout(run, ms);
    return () => clearTimeout(timer);
  },
};

export class TourError extends Error {}

export type GuideEventKind = "arrived" | "quiet" | "crowded";

export interface GuideEvent {
  readonly kind: GuideEventKind;
  readonly text: string;
  readonly artworkId: number | null;
  readonly fallback: string | null;
  isCurrent(): boolean;
  failed?(): void;
}

export interface TourControl {
  start(conversationId: string, robotId: string, plan: TourPlan): TourState;
  act(conversationId: string, action: TourAction, byAgent?: boolean): TourState;
  goTo(conversationId: string, robotId: string, stop: TourStop): TourState;
  timeLeft(conversationId: string, minutes: number): { state: TourState; removed: string[] };
  cancel(conversationId: string): void;
  state(conversationId: string): TourState | null;
  heading(conversationId: string): string | null;
  walking(conversationId: string): boolean;
}

export interface DirectorDependencies {
  venue: Venue;
  clock: Clock;
  devices(): DeviceView[];
  issueCommand(robotId: string, request: CommandRequest): Promise<CommandRecord>;
  prompt(conversationId: string, event: GuideEvent): void;
  profileOf(conversationId: string): VisitorProfile | null;
  emit(message: LiveMessage): void;
  record(conversationId: string, steps: TraceStep[]): void;
  onError?(error: unknown): void;
  write?(conversationId: string, plan: TourPlan): Promise<ReadonlyMap<number, string>>;
  remember?(conversationId: string, stop: TourStop, text: string): void;
  prepareVoice?(robotId: string, text: string): void;
  quietMs?: number;
  speechScale?: number;
}

type Kind = "tour" | "visit";

interface Interruption {
  walking: boolean;
  arrived: boolean;
  cutOff: string | null;
}

interface Tour {
  readonly conversationId: string;
  readonly robotId: string;
  readonly kind: Kind;
  readonly plan: TourPlan;
  phase: TourPhase;
  phaseEndsMs: number | null;
  problem: string | null;
  updatedMs: number;
  epoch: number;
  cancel: (() => void) | null;
  moveCommandId: string | null;
  speaking: { text: string; startedMs: number; endsMs: number } | null;
  interrupted: Interruption | null;
  quietPrompts: number;
  resumeTo: TourPhase | null;
  crowdWarned: boolean;
  deadlineMs: number;
  quietMs: number;
  lines: ReadonlyMap<number, string> | null;
  skipped: string[];
  afterVoice: (() => void) | null;
}

const FAILED_MOVES = new Set(["rejected", "failed", "timeout"]);
const ACTIVE: ReadonlySet<TourPhase> = new Set(["walking", "presenting", "listening", "answering"]);

export const speechMs = (text: string) =>
  text.split(/\s+/).filter(Boolean).length * MS_PER_WORD + SPEECH_PADDING_MS;

const by = (artist: string | null) => (artist ? ` by ${artist}` : "");

export function unsaid(text: string, spokenFraction: number): string {
  const sentences = text.match(/[^.!?]+[.!?]+["”’)]*/g)?.map((s) => s.trim()) ?? [text];
  const total = text.split(/\s+/).filter(Boolean).length;
  const spoken = total * Math.min(1, Math.max(0, spokenFraction));
  let words = 0;
  for (let i = 0; i < sentences.length; i++) {
    const length = (sentences[i] ?? "").split(/\s+/).filter(Boolean).length;
    if (words + length > spoken) return sentences.slice(i).join(" ");
    words += length;
  }
  return "";
}

export function crowding(
  venue: Venue,
  devices: readonly DeviceView[],
): { visitors: number; capacity: number } | null {
  let worst: { visitors: number; capacity: number } | null = null;
  for (const device of devices) {
    if (device.kind !== "room" || device.connectivity !== "online" || !device.telemetry) continue;
    const capacity = venue.rooms.find((room) => room.id === device.roomId)?.capacity ?? 0;
    if (capacity <= 0) continue;
    const visitors = device.telemetry.visitors;
    if (!worst || visitors / capacity > worst.visitors / worst.capacity) {
      worst = { visitors, capacity };
    }
  }
  return worst;
}

export class TourDirector implements TourControl {
  private readonly deps: DirectorDependencies;
  private readonly tours = new Map<string, Tour>();
  private readonly quietMs: number;
  private readonly speechScale: number;

  constructor(deps: DirectorDependencies) {
    this.deps = deps;
    this.quietMs = deps.quietMs ?? QUIET_MS;
    this.speechScale = deps.speechScale ?? 1;
  }

  start(conversationId: string, robotId: string, plan: TourPlan): TourState {
    if (plan.stops.length === 0) throw new TourError("the tour has no stops");
    const crowd = crowding(this.deps.venue, this.deps.devices());
    if (crowd && crowd.visitors > crowd.capacity) {
      throw new TourError(
        `the room is very crowded right now (${crowd.visitors} people, room for ${crowd.capacity}); suggest coming back in about ${COME_BACK_MINUTES} minutes`,
      );
    }
    const tour = this.open(conversationId, robotId, "tour", { ...plan, current: 0 });
    tour.deadlineMs = this.deps.clock.now() + plan.minutes * 60_000;
    if (plan.minutes <= SHORT_TOUR_MINUTES) tour.quietMs = Math.min(tour.quietMs, SHORT_QUIET_MS);
    if (plan.speedMps) {
      this.command(tour, { action: "set-speed", metresPerSecond: plan.speedMps });
    }
    this.event(
      tour,
      "started",
      `${plan.stops.length} stops, about ${Math.round(plan.minutes)} min`,
    );
    this.walk(tour);
    if (plan.express) this.write(tour);
    return this.view(tour);
  }

  cancel(conversationId: string): void {
    const tour = this.tours.get(conversationId);
    if (tour) this.close(tour, "the visitor changed their mind");
  }

  voice(conversationId: string, state: "queued" | "started" | "finished"): void {
    const tour = this.tours.get(conversationId);
    if (!tour?.afterVoice || tour.phase !== "listening") return;
    const then = tour.afterVoice;
    const now = this.deps.clock.now();
    if (state === "finished") {
      tour.speaking = null;
      this.schedule(tour, this.pauseAfter(tour), then);
      return;
    }
    if (tour.speaking && state === "started") {
      const length = tour.speaking.endsMs - tour.speaking.startedMs;
      tour.speaking = { ...tour.speaking, startedMs: now, endsMs: now + length };
    }
    const left = tour.speaking ? Math.max(0, tour.speaking.endsMs - now) : 0;
    this.schedule(tour, left + VOICE_GRACE_MS + this.pauseAfter(tour), then);
  }

  goTo(conversationId: string, robotId: string, stop: TourStop): TourState {
    const tour = this.tours.get(conversationId);
    if (!tour || tour.kind === "visit" || tour.phase === "finished") {
      const visit = this.open(conversationId, robotId, "visit", {
        stops: [stop],
        minutes: estimateMinutes([stop]),
        current: 0,
      });
      this.event(visit, "visit", stop.title);
      this.walk(visit);
      return this.view(visit);
    }
    const { plan } = tour;
    if (this.stop(tour)?.artworkId === stop.artworkId) return this.view(tour);
    const later = plan.stops.findIndex(
      (s, i) => i > plan.current && s.artworkId === stop.artworkId,
    );
    const [moved] = later >= 0 ? plan.stops.splice(later, 1) : [];
    const minutes = plan.stops[plan.current]?.minutes ?? stop.minutes;
    plan.stops.splice(plan.current + 1, 0, moved ?? { ...stop, minutes });
    plan.minutes = estimateMinutes(plan.stops);
    this.event(tour, "detour", stop.title);
    plan.current++;
    this.walk(tour);
    return this.view(tour);
  }

  timeLeft(conversationId: string, minutes: number): { state: TourState; removed: string[] } {
    const tour = this.require(conversationId);
    const { plan } = tour;
    const remaining = plan.stops.slice(plan.current);
    const keep = stopsThatFit(minutes, remaining.length);
    const each = stopMinutes(minutes, keep);
    const removed = remaining.slice(keep).map((s) => s.title);
    plan.stops.splice(
      plan.current,
      remaining.length,
      ...remaining.slice(0, keep).map((s) => ({ ...s, minutes: each })),
    );
    plan.minutes = estimateMinutes(plan.stops);
    tour.deadlineMs = this.deps.clock.now() + minutes * 60_000;
    this.event(tour, "changed", removed.length ? `removed ${removed.join(", ")}` : null);
    this.publish(tour);
    return { state: this.view(tour), removed };
  }

  act(conversationId: string, action: TourAction, byAgent = false): TourState {
    const tour = this.require(conversationId);
    switch (action) {
      case "continue":
        if (tour.phase === "waiting") this.walk(tour);
        else if (tour.phase === "paused") this.resume(tour);
        else if (tour.phase !== "walking" && !tour.interrupted?.walking) {
          this.advance(tour, !byAgent);
        }
        break;
      case "back":
        this.back(tour);
        break;
      case "pause":
        this.pause(tour);
        break;
      case "resume":
        if (tour.phase === "paused") this.resume(tour);
        break;
      case "end":
        this.finish(tour, byAgent ? null : "early");
        break;
    }
    return this.view(tour);
  }

  state(conversationId: string): TourState | null {
    const tour = this.tours.get(conversationId);
    return tour && tour.kind === "tour" ? this.view(tour) : null;
  }

  walking(conversationId: string): boolean {
    const tour = this.tours.get(conversationId);
    return tour !== undefined && (tour.phase === "walking" || tour.interrupted?.walking === true);
  }

  heading(conversationId: string): string | null {
    const tour = this.tours.get(conversationId);
    if (tour?.kind !== "tour") return null;
    if (tour.phase !== "walking" && !tour.interrupted?.walking) return null;
    return this.stop(tour)?.title ?? null;
  }

  active(): TourState[] {
    return [...this.tours.values()].filter((t) => t.kind === "tour").map((t) => this.view(t));
  }

  say(
    conversationId: string,
    robotId: string,
    kind: SpeechKind,
    text: string,
    artworkId: number | null = null,
  ): void {
    this.line(conversationId, robotId, kind, text, artworkId);
    const tour = this.tours.get(conversationId);
    if (tour && (tour.phase === "presenting" || tour.phase === "listening")) {
      this.afterSpeech(tour, text);
    }
  }

  situation(conversationId: string): string | null {
    const tour = this.tours.get(conversationId);
    return tour ? this.context(tour) : null;
  }

  visitorSpoke(conversationId: string): string | null {
    const tour = this.tours.get(conversationId);
    if (!tour) return null;
    const now = this.deps.clock.now();
    tour.quietPrompts = 0;
    const speaking = tour.speaking;
    const cutOff =
      speaking && now < speaking.endsMs
        ? unsaid(
            speaking.text,
            (now - speaking.startedMs) / Math.max(1, speaking.endsMs - speaking.startedMs),
          ) || null
        : null;
    if (tour.phase === "walking") {
      tour.interrupted = { walking: true, arrived: false, cutOff: null };
      this.command(tour, { action: "stop" });
      this.setPhase(tour, "answering");
      this.event(tour, "held", "the visitor is talking");
    } else if (ACTIVE.has(tour.phase)) {
      tour.interrupted = {
        walking: tour.interrupted?.walking ?? false,
        arrived: tour.interrupted?.arrived ?? false,
        cutOff,
      };
      if (cutOff) this.event(tour, "interrupted", null);
      this.setPhase(tour, "answering");
    }
    tour.speaking = null;
    tour.afterVoice = null;
    return this.context(tour);
  }

  visitorAnswered(conversationId: string, reply: string | null): void {
    const tour = this.tours.get(conversationId);
    if (tour?.phase !== "answering") return;
    const interrupted = tour.interrupted;
    tour.interrupted = null;
    if (interrupted?.walking) {
      if (interrupted.arrived) {
        this.arrive(tour);
        return;
      }
      this.setPhase(tour, "walking");
      this.event(tour, "resumed", "walking on");
      this.command(tour, { action: "resume" });
      return;
    }
    this.setPhase(tour, "listening");
    if (tour.plan.express) tour.quietPrompts = 1;
    this.afterSpeech(tour, reply ?? "");
  }

  observe(event: OperationsEvent): void {
    if (event.type === "robot-event" && event.event.type === "arrived") {
      const target = event.event.target;
      for (const tour of [...this.tours.values()]) {
        if (tour.robotId === event.robotId && this.stop(tour)?.exhibitId === target) {
          this.arrived(tour);
        }
      }
      return;
    }
    if (event.type === "device" && event.device.kind === "room") {
      const crowd = crowding(this.deps.venue, [event.device]);
      if (!crowd || crowd.visitors <= crowd.capacity) return;
      for (const tour of this.tours.values()) {
        if (tour.kind === "tour" && !tour.crowdWarned && ACTIVE.has(tour.phase)) {
          this.crowded(tour, crowd);
        }
      }
      return;
    }
    if (event.type === "device" && event.device.kind === "robot") {
      const device = event.device;
      for (const tour of this.tours.values()) {
        if (tour.robotId !== device.id || !ACTIVE.has(tour.phase)) continue;
        if (device.connectivity === "offline") this.hold(tour, "I've lost my connection");
        else if (device.telemetry?.state === "emergency-stop") {
          this.hold(tour, "my emergency stop has been pressed");
        }
      }
      return;
    }
    if (event.type !== "command") return;
    const record = event.command;
    for (const tour of this.tours.values()) {
      if (tour.moveCommandId !== record.commandId) continue;
      if (record.status === "done") this.arrived(tour);
      else if (FAILED_MOVES.has(record.status) && tour.phase === "walking") {
        this.wait(
          tour,
          record.detail ?? `the move ${record.status === "timeout" ? "timed out" : record.status}`,
        );
      }
    }
  }

  private open(conversationId: string, robotId: string, kind: Kind, plan: TourPlan): Tour {
    for (const other of [...this.tours.values()]) {
      if (other.robotId === robotId || other.conversationId === conversationId) {
        this.close(
          other,
          kind === "tour" ? "replaced by a new tour" : "the visitor went elsewhere",
        );
      }
    }
    const tour: Tour = {
      conversationId,
      robotId,
      kind,
      plan,
      phase: "walking",
      phaseEndsMs: null,
      problem: null,
      updatedMs: this.deps.clock.now(),
      epoch: 0,
      cancel: null,
      moveCommandId: null,
      speaking: null,
      interrupted: null,
      quietPrompts: 0,
      resumeTo: null,
      crowdWarned: false,
      deadlineMs: Number.POSITIVE_INFINITY,
      quietMs: this.quietMs,
      lines: null,
      skipped: [],
      afterVoice: null,
    };
    this.tours.set(conversationId, tour);
    return tour;
  }

  private require(conversationId: string): Tour {
    const tour = this.tours.get(conversationId);
    if (tour?.kind !== "tour") throw new TourError("there is no tour in progress");
    return tour;
  }

  private words(tour: Tour, minutes: number): number {
    const words = talkWords(minutes);
    return this.deps.profileOf(tour.conversationId)?.brief
      ? Math.round(words * BRIEF_SHARE)
      : words;
  }

  private stop(tour: Tour): TourStop | undefined {
    return tour.plan.stops[tour.plan.current];
  }

  private context(tour: Tour): string {
    const stop = this.stop(tour);
    if (!stop) return "";
    const work = `"${stop.title}"${by(stop.artist)}`;
    const held = tour.interrupted;
    const where =
      held?.walking && !held.arrived
        ? `You were walking the visitor to ${work} and stopped to listen; after your answer you walk on by yourself.`
        : tour.phase === "walking"
          ? `You are walking the visitor to ${work}; you have not arrived yet.`
          : `You are standing with the visitor in front of ${work}.`;
    const cut = held?.cutOff ? ` They cut you off; you had not yet said: "${held.cutOff}"` : "";
    if (tour.kind === "visit") return `${where}${cut}`;
    const { plan } = tour;
    const upcoming = plan.stops.slice(plan.current + 1).map((s) => `"${s.title}"`);
    return [
      `Guided tour in progress${plan.express ? " (a brisk tour of every work)" : ""}: stop ${plan.current + 1} of ${plan.stops.length}, about ${this.minutesLeft(tour).toFixed(1)} minutes left of ${Math.round(plan.minutes)}.`,
      `${where}${cut}`,
      upcoming.length > 0
        ? `Still to come: ${upcoming.join(", ")}.`
        : "This is the last stop. A visitor who asks for the next one is not asking to stop: tell them this is the last, and ask whether to show them another work or to finish.",
      ...this.leftOut(tour),
      `Keep each work to about ${this.words(tour, stop.minutes)} words.`,
    ].join(" ");
  }

  private leftOut(tour: Tour): string[] {
    if (tour.skipped.length === 0) return [];
    const works = tour.skipped.map((title) => `"${title}"`).join(", ");
    return [`Left out for lack of time: ${works}. If they ask to see one, call go_to.`];
  }

  private minutesLeft(tour: Tour): number {
    return Math.max(0, (tour.deadlineMs - this.deps.clock.now()) / 60_000);
  }

  private write(tour: Tour): void {
    const { plan } = tour;
    this.deps
      .write?.(tour.conversationId, plan)
      .then((lines) => {
        tour.lines = lines;
        if (this.tours.get(tour.conversationId) !== tour) return;
        this.prepareVoice(tour);
        if (tour.phase === "presenting") this.presentExpress(tour);
      })
      .catch((error: unknown) => {
        this.deps.onError?.(error);
        tour.lines = new Map();
        if (tour.phase === "presenting") this.presentExpress(tour);
      });
  }

  private prepareVoice(tour: Tour): void {
    for (const stop of tour.plan.stops.slice(tour.plan.current, tour.plan.current + 3)) {
      const line = tour.lines?.get(stop.artworkId);
      if (line) this.deps.prepareVoice?.(tour.robotId, line);
    }
  }

  private presentExpress(tour: Tour): void {
    const stop = this.stop(tour);
    if (!stop) return;
    const text = tour.lines?.get(stop.artworkId) ?? `This is ${stop.title}${by(stop.artist)}.`;
    this.deps.remember?.(tour.conversationId, stop, text);
    this.say(tour.conversationId, tour.robotId, "presentation", text, stop.artworkId);
    this.prepareVoice(tour);
  }

  private pauseAfter(tour: Tour): number {
    if (tour.kind === "visit") return 0;
    if (!tour.plan.express) return tour.quietMs;
    return tour.quietPrompts > 0 ? AFTER_QUESTION_MS : EXPRESS_PAUSE_MS;
  }

  private walk(tour: Tour): void {
    const stop = this.stop(tour);
    if (!stop) return;
    tour.interrupted = null;
    tour.quietPrompts = 0;
    const robot = this.deps.devices().find((d) => d.id === tour.robotId);
    const here = robot?.kind === "robot" ? robot.place : null;
    if (here === stop.exhibitId) {
      this.arrive(tour);
      return;
    }
    this.setPhase(tour, "walking");
    tour.moveCommandId = null;
    const epoch = tour.epoch;
    this.event(tour, "moving", stop.title);
    this.deps
      .issueCommand(tour.robotId, { action: "move-to", target: stop.exhibitId })
      .then((record) => {
        if (tour.epoch !== epoch && tour.phase !== "answering") return;
        tour.moveCommandId = record.commandId;
        if (FAILED_MOVES.has(record.status)) this.wait(tour, record.detail ?? record.status);
      })
      .catch((error: unknown) => {
        if (tour.epoch !== epoch) return;
        this.wait(
          tour,
          error instanceof Error ? error.message : "the robot did not take the command",
        );
      });
  }

  private arrived(tour: Tour): void {
    if (tour.phase === "walking") this.arrive(tour);
    else if (tour.phase === "answering" && tour.interrupted?.walking) {
      tour.interrupted.arrived = true;
      tour.moveCommandId = null;
    } else if (tour.phase === "paused" && tour.resumeTo === "walking") {
      tour.resumeTo = "presenting";
      tour.moveCommandId = null;
    }
  }

  private arrive(tour: Tour): void {
    const stop = this.stop(tour);
    if (!stop) return;
    tour.moveCommandId = null;
    this.event(tour, "arrived", stop.title);
    this.setPhase(tour, "presenting");
    this.express(tour, "speaking");
    if (tour.plan.express) {
      if (tour.lines) this.presentExpress(tour);
      else this.schedule(tour, WRITING_LIMIT_MS, () => this.presentExpress(tour));
      return;
    }
    const epoch = tour.epoch;
    const work = `"${stop.title}"${by(stop.artist)} (artwork id ${stop.artworkId})`;
    const stay =
      "Only speak: call no tool and do not move on, even if the visitor asked for the next work on the way, because this is it.";
    const text =
      tour.kind === "visit"
        ? `You have arrived at ${work}, where the visitor asked to go. Present it now in about ${this.words(tour, 1)} words: what the visitor sees and one interesting fact, then invite a question. ${stay}`
        : `You have arrived at ${work}, stop ${tour.plan.current + 1} of ${tour.plan.stops.length}. Present it now in about ${this.words(tour, stop.minutes)} words: what the visitor sees and one interesting fact, then invite a reaction or a question. ${stay}`;
    this.deps.prompt(tour.conversationId, {
      kind: "arrived",
      text,
      artworkId: stop.artworkId,
      fallback: `Here is ${stop.title}${by(stop.artist)}.`,
      isCurrent: () => tour.epoch === epoch && this.tours.get(tour.conversationId) === tour,
    });
  }

  private afterSpeech(tour: Tour, text: string): void {
    const ms = Math.round(speechMs(text) * this.speechScale);
    const startedMs = this.deps.clock.now();
    tour.speaking = text ? { text, startedMs, endsMs: startedMs + ms } : null;
    if (tour.kind === "visit") {
      tour.afterVoice = null;
      this.schedule(tour, ms, () => this.close(tour, null));
      return;
    }
    this.setPhase(tour, "listening");
    this.express(tour, "listening");
    tour.afterVoice = tour.plan.express
      ? () => this.advance(tour, false, true)
      : () => this.quiet(tour);
    this.schedule(tour, ms + this.pauseAfter(tour), tour.afterVoice);
  }

  private quiet(tour: Tour): void {
    tour.speaking = null;
    if (tour.quietPrompts >= MAX_QUIET_PROMPTS) {
      this.event(tour, "continue", "silence");
      this.advance(tour, true, true);
      return;
    }
    tour.quietPrompts++;
    const epoch = tour.epoch;
    const next = tour.plan.stops[tour.plan.current + 1];
    this.deps.prompt(tour.conversationId, {
      kind: "quiet",
      text: `The visitor has said nothing for ${Math.round(tour.quietMs / 1000)} seconds. ${
        next
          ? `Either call next_stop and say in a few words that you are moving on to "${next.title}", or ask one short question.`
          : "This was the last stop: thank them in a sentence and call end_tour."
      }`,
      artworkId: null,
      fallback: null,
      isCurrent: () => tour.epoch === epoch && this.tours.get(tour.conversationId) === tour,
      failed: () => this.advance(tour, true, true),
    });
  }

  private advance(tour: Tour, announce: boolean, byItself = false): void {
    const { plan } = tour;
    let skipping = "";
    if (byItself && !plan.express) {
      const fits = stopsThatFit(this.minutesLeft(tour), plan.stops.length);
      const dropped = plan.stops.splice(plan.current + 1 + fits).map((s) => s.title);
      if (dropped.length > 0) {
        tour.skipped.push(...dropped);
        skipping = `We're short on time, so we'll skip ${dropped.join(" and ")}.`;
        this.event(tour, "changed", `out of time for ${dropped.join(", ")}`);
      }
    }
    if (plan.current >= plan.stops.length - 1) {
      if (skipping) this.speak(tour, "notice", skipping);
      this.finish(tour, announce || byItself ? "last" : null);
      return;
    }
    plan.current++;
    const next = this.stop(tour);
    if (announce && next) {
      const opening = skipping || "Let's move on.";
      this.speak(tour, "transition", `${opening} Please follow me to ${next.title}.`);
    }
    this.walk(tour);
  }

  private back(tour: Tour): void {
    if (tour.plan.current === 0) throw new TourError("this is already the first stop");
    this.event(tour, "back", null);
    tour.plan.current--;
    this.walk(tour);
  }

  private pause(tour: Tour): void {
    if (tour.phase === "paused" || tour.phase === "waiting" || tour.phase === "finished") return;
    const walking =
      tour.phase === "walking" || (tour.interrupted?.walking === true && !tour.interrupted.arrived);
    const arrivedWhileHeld = tour.interrupted?.walking === true && tour.interrupted.arrived;
    if (tour.phase === "walking") this.command(tour, { action: "stop" });
    tour.resumeTo = walking ? "walking" : arrivedWhileHeld ? "presenting" : "listening";
    tour.interrupted = null;
    this.setPhase(tour, "paused");
    this.event(tour, "paused", null);
  }

  private resume(tour: Tour): void {
    this.event(tour, "resumed", null);
    const to = tour.resumeTo;
    tour.resumeTo = null;
    if (to === "walking") {
      this.setPhase(tour, "walking");
      this.command(tour, { action: "resume" });
    } else if (to === "presenting") {
      this.arrive(tour);
    } else {
      this.setPhase(tour, "listening");
      this.afterSpeech(tour, "");
    }
  }

  private crowded(tour: Tour, crowd: { visitors: number; capacity: number }): void {
    tour.crowdWarned = true;
    this.event(tour, "crowded", `${crowd.visitors} people, room for ${crowd.capacity}`);
    if (tour.phase === "answering") return;
    this.deps.prompt(tour.conversationId, {
      kind: "crowded",
      text: `The room just became very crowded (${crowd.visitors} people, room for ${crowd.capacity}). In one sentence, tell the visitor you will keep the rest of the tour short, and call set_time_left with about 3 minutes.`,
      artworkId: null,
      fallback: null,
      isCurrent: () => this.tours.get(tour.conversationId) === tour && tour.phase !== "finished",
    });
  }

  private hold(tour: Tour, reason: string): void {
    tour.moveCommandId = null;
    tour.interrupted = null;
    tour.speaking = null;
    this.setPhase(tour, "waiting", reason);
    this.event(tour, "waiting", reason);
    this.speak(
      tour,
      "notice",
      `I have to stop for a moment: ${reason}. Tap Continue when you'd like me to carry on.`,
    );
  }

  private wait(tour: Tour, reason: string): void {
    tour.moveCommandId = null;
    tour.interrupted = null;
    this.setPhase(tour, "waiting", reason);
    this.event(tour, "waiting", reason);
    this.speak(
      tour,
      "notice",
      `I can't get to ${this.stop(tour)?.title ?? "that work"} right now: ${reason}. Tap Continue when you'd like me to try again.`,
    );
  }

  private finish(tour: Tour, goodbye: "last" | "early" | null): void {
    this.setPhase(tour, "finished");
    this.event(tour, goodbye === "early" || goodbye === null ? "ended" : "finished", null);
    if (goodbye) {
      this.speak(
        tour,
        "goodbye",
        goodbye === "last"
          ? "That was our last stop. Thank you for touring with me! I'm heading back to my dock, and you can keep asking me questions."
          : "Of course, we'll end the tour here. Thank you for coming along! You can keep asking me questions.",
      );
    }
    this.express(tour, "happy");
    this.slowDown(tour);
    this.command(tour, { action: "dock" });
    this.tours.delete(tour.conversationId);
  }

  private slowDown(tour: Tour): void {
    if (!tour.plan.speedMps) return;
    this.command(tour, { action: "set-speed", metresPerSecond: NORMAL_SPEED_MPS });
  }

  private close(tour: Tour, reason: string | null): void {
    tour.cancel?.();
    this.slowDown(tour);
    if (tour.kind === "tour") {
      this.setPhase(tour, "finished", reason);
      this.event(tour, "ended", reason);
    }
    if (this.tours.get(tour.conversationId) === tour) this.tours.delete(tour.conversationId);
  }

  private setPhase(tour: Tour, phase: TourPhase, problem: string | null = null): void {
    tour.cancel?.();
    tour.cancel = null;
    tour.epoch++;
    tour.phase = phase;
    tour.problem = problem;
    tour.phaseEndsMs = null;
    tour.updatedMs = this.deps.clock.now();
    this.publish(tour);
  }

  private schedule(tour: Tour, ms: number, run: () => void): void {
    tour.cancel?.();
    const epoch = tour.epoch;
    tour.phaseEndsMs = this.deps.clock.now() + ms;
    tour.cancel = this.deps.clock.after(ms, () => {
      if (tour.epoch === epoch) run();
    });
    this.publish(tour);
  }

  private view(tour: Tour): TourState {
    return {
      conversationId: tour.conversationId,
      robotId: tour.robotId,
      phase: tour.phase,
      plan: { ...tour.plan, stops: [...tour.plan.stops] },
      audience: this.deps.profileOf(tour.conversationId)?.audience ?? "general",
      phaseEndsMs: tour.phaseEndsMs,
      problem: tour.problem,
      updatedMs: tour.updatedMs,
    };
  }

  private publish(tour: Tour): void {
    if (tour.kind === "tour") this.deps.emit({ type: "tour", tour: this.view(tour) });
  }

  private speak(tour: Tour, kind: SpeechKind, text: string, artworkId: number | null = null) {
    this.line(tour.conversationId, tour.robotId, kind, text, artworkId);
  }

  private line(
    conversationId: string,
    robotId: string,
    kind: SpeechKind,
    text: string,
    artworkId: number | null,
  ): void {
    const atMs = this.deps.clock.now();
    this.deps.emit({
      type: "speech",
      line: { conversationId, robotId, kind, text, artworkId, atMs },
    });
    this.deps.record(conversationId, [{ type: "robot", atMs, kind, text, artworkId }]);
  }

  private event(tour: Tour, event: string, detail: string | null): void {
    this.deps.record(tour.conversationId, [
      { type: "tour", atMs: this.deps.clock.now(), event, detail },
    ]);
  }

  private command(tour: Tour, request: CommandRequest): void {
    this.deps
      .issueCommand(tour.robotId, request)
      .catch((error: unknown) => this.deps.onError?.(error));
  }

  private express(tour: Tour, expression: Expression): void {
    const robot = this.deps.devices().find((d) => d.id === tour.robotId);
    if (robot?.connectivity !== "online") return;
    this.command(tour, { action: "set-expression", expression });
  }
}
