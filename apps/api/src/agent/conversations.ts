import { randomUUID } from "node:crypto";
import {
  type ConversationDetail,
  type ConversationSummary,
  type SpeechKind,
  type TourAction,
  type TourState,
  TraceStep,
  type TurnResult,
  type VisitorProfile,
} from "@museum/api-contract";
import type { Expression } from "@museum/protocol";
import type { Sql } from "../db/database.ts";
import type { GuideEvent, TourControl } from "../tour/director.ts";
import {
  type ConversationState,
  type GuideAgent,
  ROBOT_EVENT,
  remember,
  SILENT_REPLY,
  whatItDid,
} from "./agent.ts";
import { orderIn } from "./intents.ts";
import { type AgentWorld, describeProfile, emptyProfile, factsHere, liveStatus } from "./tools.ts";

export interface ConversationStore {
  createConversation(id: string, robotId: string, startedMs: number): Promise<void>;
  appendSteps(id: string, turn: number, steps: readonly TraceStep[]): Promise<void>;
  conversations(limit: number): Promise<ConversationSummary[]>;
  conversation(id: string): Promise<ConversationDetail | null>;
}

export class UnknownConversationError extends Error {}
export class UnknownRobotError extends Error {}

export class PostgresConversationStore implements ConversationStore {
  private readonly sql: Sql;

  constructor(sql: Sql) {
    this.sql = sql;
  }

  async createConversation(id: string, robotId: string, startedMs: number) {
    await this.sql`
      INSERT INTO conversations (id, robot_id, started_at)
      VALUES (${id}, ${robotId}, ${new Date(startedMs)})
    `;
  }

  async appendSteps(id: string, turn: number, steps: readonly TraceStep[]) {
    if (steps.length === 0) return;
    await this.sql.begin(async (tx) => {
      const [{ next } = { next: 0 }] = await tx<{ next: number }[]>`
        SELECT coalesce(max(seq) + 1, 0)::int AS next FROM conversation_steps
        WHERE conversation_id = ${id}
      `;
      const rows = steps.map((step, i) => ({
        conversation_id: id,
        seq: next + i,
        turn,
        type: step.type,
        at: new Date(step.atMs),
        data: tx.json(step as never),
      }));
      await tx`INSERT INTO conversation_steps ${tx(rows)}`;
    });
  }

  private async summaries(id: string | null, limit: number): Promise<ConversationSummary[]> {
    const rows = await this.sql<
      {
        id: string;
        robot_id: string;
        started_at: Date;
        turns: number;
        robot_lines: number;
        first: string | null;
      }[]
    >`
      SELECT c.id, c.robot_id, c.started_at,
             (SELECT count(*)::int FROM conversation_steps s
               WHERE s.conversation_id = c.id AND s.type = 'visitor') AS turns,
             (SELECT count(*)::int FROM conversation_steps s
               WHERE s.conversation_id = c.id AND s.type = 'robot') AS robot_lines,
             (SELECT s.data->>'text' FROM conversation_steps s
               WHERE s.conversation_id = c.id AND s.type = 'visitor'
               ORDER BY s.seq LIMIT 1) AS first
      FROM conversations c
      ${id === null ? this.sql`` : this.sql`WHERE c.id = ${id}`}
      ORDER BY c.started_at DESC
      LIMIT ${limit}
    `;
    return rows.map((row) => ({
      id: row.id,
      robotId: row.robot_id,
      startedMs: row.started_at.getTime(),
      turns: row.turns,
      robotLines: row.robot_lines,
      firstQuestion: row.first,
    }));
  }

  conversations(limit: number): Promise<ConversationSummary[]> {
    return this.summaries(null, limit);
  }

  async conversation(id: string): Promise<ConversationDetail | null> {
    const [summary] = await this.summaries(id, 1);
    if (!summary) return null;
    const rows = await this.sql<{ data: unknown }[]>`
      SELECT data FROM conversation_steps WHERE conversation_id = ${id} ORDER BY seq
    `;
    return { ...summary, steps: rows.map((row) => TraceStep.parse(row.data)) };
  }
}

export interface TourGuide extends TourControl {
  visitorSpoke(conversationId: string): string | null;
  visitorAnswered(conversationId: string, reply: string | null): void;
  situation(conversationId: string): string | null;
  voice?(conversationId: string, state: "queued" | "started" | "finished"): void;
  say(
    conversationId: string,
    robotId: string,
    kind: SpeechKind,
    text: string,
    artworkId?: number | null,
  ): void;
}

export interface ConversationServiceDependencies {
  agent: GuideAgent;
  store: ConversationStore;
  world: AgentWorld;
  now: () => number;
  tours?: TourGuide;
  onError?: (error: unknown) => void;
}

export class NoTourError extends Error {}

const EVENT_SPEECH: Record<GuideEvent["kind"], SpeechKind> = {
  arrived: "presentation",
  quiet: "reply",
  crowded: "reply",
};

const EVENT_TOOLS: Record<GuideEvent["kind"], readonly string[]> = {
  arrived: [],
  quiet: ["next_stop", "end_tour"],
  crowded: ["set_time_left", "end_tour"],
};

export class ConversationService {
  private readonly deps: ConversationServiceDependencies;
  private readonly states = new Map<string, ConversationState>();
  private readonly queues = new Map<string, Promise<unknown>>();

  constructor(deps: ConversationServiceDependencies) {
    this.deps = deps;
  }

  async start(robotId: string): Promise<string> {
    const robot = this.deps.world.devices().find((d) => d.id === robotId);
    if (robot?.kind !== "robot") throw new UnknownRobotError(robotId);
    const id = randomUUID();
    await this.deps.store.createConversation(id, robotId, this.deps.now());
    this.states.set(id, { id, robotId, tour: null, profile: emptyProfile(), history: [] });
    return id;
  }

  private express(state: ConversationState, expression: Expression) {
    const robot = this.deps.world.devices().find((d) => d.id === state.robotId);
    if (robot?.connectivity !== "online") return;
    this.deps.world
      .issueCommand(state.robotId, { action: "set-expression", expression })
      .catch((error: unknown) => this.deps.onError?.(error));
  }

  private enqueue<T>(id: string, work: () => Promise<T>): Promise<T> {
    const previous = this.queues.get(id) ?? Promise.resolve();
    const next = previous.catch(() => {}).then(work);
    this.queues.set(id, next);
    return next;
  }

  record(id: string, steps: TraceStep[]): void {
    const state = this.states.get(id);
    if (!state || steps.length === 0) return;
    void this.enqueue(id, () => this.deps.store.appendSteps(id, state.history.length, steps)).catch(
      (error: unknown) => this.deps.onError?.(error),
    );
  }

  private stateOf(id: string): ConversationState {
    const state = this.states.get(id);
    if (!state) throw new UnknownConversationError(id);
    return state;
  }

  private toursOrFail(): TourGuide {
    if (!this.deps.tours) throw new NoTourError("guided tours are not available");
    return this.deps.tours;
  }

  profileOf(id: string): VisitorProfile | null {
    return this.states.get(id)?.profile ?? null;
  }

  rememberPresentation(id: string, title: string, text: string): void {
    const state = this.states.get(id);
    if (!state) return;
    remember(
      state,
      { role: "system", content: `${ROBOT_EVENT} You have arrived at "${title}".` },
      text,
    );
  }

  voice(id: string, voiceState: "queued" | "started" | "finished"): void {
    this.stateOf(id);
    this.deps.tours?.voice?.(id, voiceState);
  }

  tourAction(id: string, action: TourAction): TourState {
    this.stateOf(id);
    return this.toursOrFail().act(id, action);
  }

  private situation(state: ConversationState, tour: string | null): string {
    const { world } = this.deps;
    return [
      factsHere(world, state.robotId),
      liveStatus(world, state.robotId),
      describeProfile(state.profile),
      tour,
    ]
      .filter(Boolean)
      .join("\n\n");
  }

  prompt(id: string, event: GuideEvent): void {
    const state = this.states.get(id);
    const tours = this.deps.tours;
    if (!state || !tours) return;
    void this.enqueue(id, async () => {
      if (!event.isCurrent()) return;
      const index = state.history.length;
      const kind = EVENT_SPEECH[event.kind];
      try {
        const { reply, steps } = await this.deps.agent.respond(
          state,
          { from: "robot", text: event.text, tools: EVENT_TOOLS[event.kind] },
          this.situation(state, tours.situation(id)),
        );
        await this.deps.store.appendSteps(id, index, steps);
        const line = reply === SILENT_REPLY && event.fallback ? event.fallback : reply;
        tours.say(id, state.robotId, kind, line, event.artworkId);
      } catch (error) {
        this.deps.onError?.(error);
        if (event.fallback) tours.say(id, state.robotId, kind, event.fallback, event.artworkId);
        else if (event.isCurrent()) event.failed?.();
      }
    }).catch((error: unknown) => this.deps.onError?.(error));
  }

  private async obey(
    state: ConversationState,
    text: string,
  ): Promise<{ reply: string; steps: TraceStep[] } | null> {
    const order = orderIn(text);
    if (!order) return null;
    const { world, tours, now } = this.deps;
    const robot = world.devices().find((d) => d.id === state.robotId);
    if (robot?.kind !== "robot" || robot.connectivity !== "online") return null;
    const doing = robot.telemetry?.state;
    if (doing === "emergency-stop" || doing === "fault") return null;
    const touring = tours?.state(state.id) ?? null;
    const walking = tours?.walking(state.id) === true;

    const answer = (reply: string, name?: string, args: object = {}) => {
      const atMs = now();
      const steps: TraceStep[] = [{ type: "visitor", atMs, text }];
      if (name) {
        const result = { obeyed: order };
        steps.push({ type: "tool", atMs, name, arguments: args, ok: true, result, ms: 0 });
      }
      steps.push({ type: "reply", atMs, text: reply });
      remember(state, { role: "user", content: text }, reply, whatItDid(steps));
      return { reply, steps };
    };

    if (order === "halt") {
      const underWay = doing === "moving" || doing === "paused" || walking;
      if (!underWay && !touring) return null;
      if (touring) tours?.act(state.id, "pause", true);
      else {
        tours?.cancel(state.id);
        await world.issueCommand(state.robotId, { action: "stop" });
      }
      return answer("Okay, I'm stopping here.", "pause_tour");
    }

    const { dock } = world.venue;
    if (!touring && !walking && robot.place === dock.id && doing !== "moving") {
      return answer("I'm already at the robot bay.");
    }
    if (touring) tours?.act(state.id, "end", true);
    else {
      tours?.cancel(state.id);
      await world.issueCommand(state.robotId, { action: "dock" });
    }
    return answer("Okay, I'm heading back to the robot bay.", "go_to", { exhibit_id: dock.id });
  }

  send(id: string, text: string): Promise<TurnResult> {
    const state = this.states.get(id);
    if (!state) return Promise.reject(new UnknownConversationError(id));
    return this.enqueue(id, async () => {
      const index = state.history.length;
      const obeyed = await this.obey(state, text);
      if (obeyed) {
        await this.deps.store.appendSteps(id, index, obeyed.steps);
        this.express(state, "speaking");
        return { conversationId: id, ...obeyed, tour: state.tour, profile: state.profile };
      }
      this.express(state, "thinking");
      const tours = this.deps.tours;
      const situation = this.situation(state, tours?.visitorSpoke(id) ?? null);
      try {
        const { reply, steps } = await this.deps.agent.respond(
          state,
          { from: "visitor", text },
          situation,
        );
        await this.deps.store.appendSteps(id, index, steps);
        this.express(state, "speaking");
        tours?.visitorAnswered(id, reply);
        return { conversationId: id, reply, steps, tour: state.tour, profile: state.profile };
      } catch (error) {
        tours?.visitorAnswered(id, null);
        const message = error instanceof Error ? error.message : String(error);
        await this.deps.store
          .appendSteps(id, index, [
            { type: "visitor", atMs: this.deps.now(), text },
            { type: "error", atMs: this.deps.now(), message },
          ])
          .catch(() => {});
        this.express(state, "sad");
        throw error;
      }
    });
  }
}
