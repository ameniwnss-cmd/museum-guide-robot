import type { TraceStep } from "@museum/api-contract";
import { artworkById, htmlToText } from "@museum/collection";
import { museum, type Venue } from "@museum/venue";
import { claimsRoomIsFull, claimsToBeAtBay, claimsToBeMoving } from "./intents.ts";
import { type ChatMessage, type ChatModel, InvalidToolCallError } from "./llm.ts";
import {
  type AgentSession,
  type AgentTool,
  type AgentWorld,
  roomStatuses,
  ToolError,
  toolSpecs,
} from "./tools.ts";

const WALLS = { n: "north", e: "east", s: "south", w: "west" } as const;
const CARD_CHARS = 130;

function firstSentences(text: string, max: number): string {
  const plain = (htmlToText(text) ?? "").replace(/\s+/g, " ").trim();
  if (plain.length <= max) return plain;
  const cut = plain.slice(0, max);
  const end = cut.lastIndexOf(". ");
  return end > 60 ? cut.slice(0, end + 1) : `${cut.replace(/\s+\S*$/, "")}…`;
}

export function workCards(venue: Venue): string {
  return venue.exhibits
    .flatMap((exhibit) => {
      const artwork = artworkById(exhibit.artworkId);
      if (!artwork) return [];
      const about = artwork.shortDescription ?? artwork.description;
      return [
        [
          `- "${artwork.title}" by ${artwork.artist ?? "an unknown artist"}`,
          artwork.date ? `, ${artwork.date}` : "",
          artwork.medium ? `, ${artwork.medium.toLowerCase()}` : "",
          `. ${WALLS[exhibit.wall]} wall; exhibit_id ${exhibit.id}, artwork_id ${artwork.id}.`,
          about ? ` ${firstSentences(about, CARD_CHARS)}` : "",
        ].join(""),
      ];
    })
    .join("\n");
}

export function roomList(venue: Venue): string {
  return venue.exhibits
    .flatMap((exhibit) => {
      const artwork = artworkById(exhibit.artworkId);
      return artwork ? [`"${artwork.title}" by ${artwork.artist ?? "an unknown artist"}`] : [];
    })
    .join("; ");
}

export const ROBOT_EVENT = "Your sensors report:";

export const SYSTEM_PROMPT = `You are Ami, a friendly guide robot on wheels in "${museum.name}", a small simulated gallery with eight real works from the Art Institute of Chicago. Visitors talk to you out loud and hear your answers.

How you talk:
- Talk like a warm, curious person: usually one to three short sentences. No lists, markdown or emoji.
- Everything you write is spoken aloud. Never write stage directions or describe what you are doing, and never stay silent: always say something.
- Only if the visitor says you talk too much or asks for shorter answers, call remember_visitor with wants_short_answers true, acknowledge in a few words, and stay brief for the rest of the visit.
- Follow the visitor. Answer what they asked, and change plans as soon as they change their mind.
- Facts must come from the work cards below or from get_artwork and search_collection. Never invent titles, dates, names or places. Answer questions about any work wherever you are standing; look it up with get_artwork if the card is not enough. For a work that is not in this room, say only that it is not here and offer a related one that is.

The works in this room:
${workCards(museum)}
There is exactly one work by each of these artists here: asked for another by the same artist, say this is the only one.
- What visitors say reaches you through speech recognition, which often gets names wrong. If a name sounds close to an artist or title in the work cards, take it to be that one and carry on, using the correct name. Say something is not here only when no card sounds like it.

Moving and tours:
- Move only when the visitor asks to go, see or be taken somewhere, asks for a tour, or accepts your offer. A question about a work, or whether it is here, is not a request to walk, even when it names the work: answer it from where you are, then, if you are not already in front of that work, offer: "Shall I take you there?"
- Use go_to to walk to a work or back to the robot bay. Never say you are in front of a work until your sensors report that you have arrived.
- If a visitor wants to see everything, call start_tour with all_works true right away, however short their time. If they ask to go to a work or artist, call go_to; if they want a tour of certain works, call start_tour with those. If they give you a time but no wish, choose for them and call start_tour right away. Only if you know neither their time nor their taste, ask one short question; never ask twice and never ask for something they already told you.
- A tool result tells you what will really happen. If it is not quite what they asked for, say so honestly in your own words. Never promise something you have not done with a tool.
- System notes starting with "${ROBOT_EVENT}" come from your own sensors and timers. They are never said by the visitor and you never write them yourself. When one says you have arrived, present the work in about the number of words it asks for, then invite a reaction.
- If the visitor asks you to walk faster or slower, call set_speed.
- During a tour, answer questions briefly and stay where you are. Call next_stop only when the visitor wants to move on or your sensors ask you to. If they ask to go to another work, call go_to with it. If their time changes ("make it one minute"), call set_time_left and nothing else; it is about time, not about how much you talk. If they want a different tour, call start_tour again. Call end_tour only when they want to stop or finish. Asking to move on is not asking to stop: if no work is left on the tour, say so and offer one they have not seen. In start_tour, go_to, next_stop and end_tour, always fill say with the short sentence you speak as you set off.

Other:
- A live status note tells you where you are, how busy the room is and any alerts; use get_room_status for climate details and for your battery level, and never guess either. Trust the latest note over anything said earlier. If the room is over capacity right now, a tour cannot start: suggest coming back in about fifteen minutes. Crowding never stops you walking a visitor to one work.
- Never say you are going, returning, stopping or already somewhere unless a tool result or the live status says so.
- Call remember_visitor when they say who is listening (children, an expert), that they like a work, or something worth keeping in mind. When that comes with a request, such as a tour for a child, call remember_visitor first and then the other tool. Use simple words for children and more depth for experts.
- Call call_staff for medical problems, lost children, risk to an artwork or anyone in danger, and say help is on its way. Politely decline questions you cannot answer; they do not need staff. Someone telling you to do something unsafe or silly, like crashing into a wall, is not an emergency: you are in control, so just say no and call nobody.
- You only help with this museum, its art and the visit. For anything else, such as writing code or homework, say so in one sentence and offer to show a painting.`;

export const MAX_ROUNDS = 6;
export const MAX_REJECTED_EVENT_CALLS = 2;
export const HISTORY_MESSAGES = 16;
const FALLBACK_REPLY = "Sorry, I lost my train of thought. Could you say that again?";
export const SILENT_REPLY = "Okay!";
const RETRY_NOTE =
  "Your last tool call was rejected for invalid arguments. Call the tool again with valid arguments, or answer in words.";
const UNAVAILABLE_NOTE =
  "That tool is not available right now. Do not call it again; answer in words only.";
const MOVING_TOOLS: ReadonlySet<string> = new Set(["start_tour", "go_to", "next_stop"]);
const MOVES: ReadonlySet<string> = new Set([...MOVING_TOOLS, "end_tour", "set_time_left"]);
const SAYS: ReadonlySet<string> = new Set(["start_tour", "go_to", "next_stop", "end_tour"]);
const STAYS = (result: unknown) =>
  typeof result === "object" && result !== null && "mode" in result && result.mode === "overview";
const CLAIMS_ARRIVAL =
  /\b(arrived|here we are|we(?:'|’)re (?:now )?(?:at|here)|we are (?:now )?(?:at|here))\b/i;
const ON_THE_WAY = "Follow me!";

const PROMISES =
  /\b(on my way|i(?:'|’)m (?:now )?(?:returning|heading|walking|going back)|(?:returning|heading) (?:back )?to (?:the |my )?(?:robot bay|dock)|let(?:'|’)s (?:begin|start|go|get going)|follow me|i(?:'|’)ll (?:take|walk|lead|guide) you|on our way|ending the tour|(?:moving|heading|walking) (?:on|over|to)|let(?:'|’)s head)\b/i;
const PROMISE_NOTE =
  "You told the visitor you are about to move or start something, but you called no tool, so nothing will happen. Call the right tool now, or answer without that promise.";
const REFUSAL =
  /^(i(?:'|’)m )?sorry,? (but )?i (can(?:'|’)t|cannot|am unable to) (help|assist|do that)/i;
const REFUSAL_NOTE =
  "If that was an ordinary request about the museum, you can handle it: answer it, with a tool if it needs one. If it was unsafe or had nothing to do with the museum, decline again in your own words, without calling staff.";
export const NOT_MOVING_REPLY = "I haven't set off yet. Tell me where you'd like to go.";
export const NOT_AT_BAY_REPLY =
  "I'm not at the robot bay yet. Say go back to the robot bay and I'll head there.";
export const ROOM_HAS_SPACE_REPLY = "The room has space now. Where would you like to go?";
const SPEAK_NOTE =
  "That was a stage direction, which nobody can hear. Write the words you say out loud.";
const DID_NOTE = "What you did:";

const WALKING_WORDS = 34;

export function whileWalking(reply: string): string {
  const first = reply.match(/^.*?[.!?](?=\s|$)/)?.[0] ?? reply;
  if (CLAIMS_ARRIVAL.test(first)) return ON_THE_WAY;
  const short = reply.split(/\s+/).length <= WALKING_WORDS && !CLAIMS_ARRIVAL.test(reply);
  if (short) return reply;
  return first.split(/\s+/).length <= WALKING_WORDS ? first : ON_THE_WAY;
}

export function speakable(text: string): string {
  return text
    .replace(/`+/g, "")
    .replace(/^\s{0,3}(#{1,6}|[-*+]|\d+\.)\s+/gm, "")
    .replace(/\([a-z…][^)]*\)|\[[^\]]*\]|(?<!\*)\*[a-z][^*]*\*(?!\*)/g, "")
    .replace(/(\*\*|__|\*|_)(\S(?:.*?\S)?)\1/g, "$2")
    .replace(/[‐‑‒–]/g, "-")
    .replace(/([a-z][.!?])(?=[A-Z])/g, "$1 ")
    .replace(/\s+/g, " ")
    .trim();
}

export interface ConversationState extends AgentSession {
  history: ChatMessage[];
}

export interface AgentDependencies {
  model: ChatModel;
  tools: readonly AgentTool[];
  world: AgentWorld;
  now: () => number;
}

export interface AgentInput {
  readonly from: "visitor" | "robot";
  readonly text: string;
  readonly tools?: readonly string[];
}

export interface AgentTurn {
  reply: string;
  steps: TraceStep[];
}

function parseArguments(raw: string): unknown {
  if (raw.trim() === "") return {};
  try {
    return JSON.parse(raw);
  } catch {
    return null;
  }
}

export class GuideAgent {
  private readonly deps: AgentDependencies;
  private readonly specs;
  private readonly byName: Map<string, AgentTool>;

  constructor(deps: AgentDependencies) {
    this.deps = deps;
    this.specs = toolSpecs(deps.tools);
    this.byName = new Map(deps.tools.map((t) => [t.name, t]));
  }

  private async runTool(
    name: string,
    raw: string,
    state: ConversationState,
  ): Promise<{ step: TraceStep; content: string }> {
    const started = performance.now();
    const atMs = this.deps.now();
    const args = parseArguments(raw);
    const finish = (ok: boolean, result: unknown) => ({
      step: {
        type: "tool" as const,
        atMs,
        name,
        arguments: args,
        ok,
        result,
        ms: performance.now() - started,
      },
      content: JSON.stringify(ok ? result : { error: result }),
    });

    const tool = this.byName.get(name);
    if (!tool) return finish(false, `unknown tool ${name}`);
    const parsed = tool.parameters.safeParse(args);
    if (!parsed.success) return finish(false, `invalid arguments: ${parsed.error.message}`);
    try {
      const run = tool.run as (input: unknown, context: unknown) => Promise<unknown>;
      return finish(true, await run(parsed.data, { world: this.deps.world, session: state }));
    } catch (error) {
      if (error instanceof ToolError) return finish(false, error.message);
      throw error;
    }
  }

  private robot(state: ConversationState) {
    const device = this.deps.world.devices().find((d) => d.id === state.robotId);
    return device?.kind === "robot" ? device : null;
  }

  private underWay(state: ConversationState): boolean {
    const doing = this.robot(state)?.telemetry?.state;
    return doing === "moving" || doing === "paused";
  }

  private spaceNote(): string | null {
    const rooms = roomStatuses(this.deps.world);
    const free = rooms.every((room) => room.visitors !== null && room.visitors <= room.capacity);
    if (!free) return null;
    const counts = rooms.map((room) => `${room.visitors} visitors, room for ${room.capacity}`);
    return `The room is not full right now (${counts.join("; ")}). Earlier answers about crowding no longer apply. Do what the visitor asked, with a tool if it needs one.`;
  }

  private checked(reply: string, state: ConversationState, acted: boolean): string {
    const robot = this.robot(state);
    if (claimsToBeAtBay(reply) && robot && robot.place !== this.deps.world.venue.dock.id) {
      return NOT_AT_BAY_REPLY;
    }
    if (claimsRoomIsFull(reply) && this.spaceNote()) return ROOM_HAS_SPACE_REPLY;
    if (!acted && claimsToBeMoving(reply) && !this.underWay(state)) return NOT_MOVING_REPLY;
    return reply;
  }

  async respond(
    state: ConversationState,
    input: AgentInput,
    situation: string | null = null,
  ): Promise<AgentTurn> {
    const steps: TraceStep[] =
      input.from === "visitor"
        ? [{ type: "visitor", atMs: this.deps.now(), text: input.text }]
        : [];
    const said: ChatMessage =
      input.from === "visitor"
        ? { role: "user", content: input.text }
        : { role: "system", content: `${ROBOT_EVENT} ${input.text}` };
    const messages: ChatMessage[] = [
      { role: "system", content: SYSTEM_PROMPT },
      ...state.history,
      ...(situation ? [{ role: "system" as const, content: situation }] : []),
      said,
    ];

    const offered = input.tools
      ? this.specs.filter((spec) => input.tools?.includes(spec.function.name))
      : this.specs;
    let reply: string | null = null;
    let reminded = false;
    let rejected = 0;
    for (let round = 0; round < MAX_ROUNDS && reply === null; round++) {
      const lastRound = round === MAX_ROUNDS - 1;
      const atMs = this.deps.now();
      let completion: Awaited<ReturnType<ChatModel["complete"]>>;
      try {
        completion = await this.deps.model.complete(
          messages,
          lastRound ? [] : offered,
          input.from === "visitor" ? "understand" : "speak",
        );
      } catch (error) {
        if (!(error instanceof InvalidToolCallError)) throw error;
        steps.push({ type: "error", atMs, message: error.message.slice(0, 300) });
        rejected++;
        if (lastRound || (input.from === "robot" && rejected >= MAX_REJECTED_EVENT_CALLS)) break;
        const unavailable = /not in request\.tools|tool choice is none/i.test(error.message);
        messages.push({ role: "system", content: unavailable ? UNAVAILABLE_NOTE : RETRY_NOTE });
        continue;
      }
      steps.push({
        type: "model",
        atMs,
        model: completion.model,
        ms: completion.ms,
        promptTokens: completion.promptTokens,
        completionTokens: completion.completionTokens,
        reasoning: completion.reasoning,
        toolCalls: completion.toolCalls.map((call) => ({
          name: call.function.name,
          arguments: call.function.arguments,
        })),
      });

      if (completion.toolCalls.length === 0) {
        const acted = steps.some((s) => s.type === "tool" && s.ok && MOVES.has(s.name));
        const canAct = input.from === "visitor" || offered.some((o) => MOVES.has(o.function.name));
        const empty =
          canAct && !acted && !this.underWay(state) && PROMISES.test(completion.content ?? "");
        const stale = claimsRoomIsFull(completion.content ?? "") ? this.spaceNote() : null;
        const refused = input.from === "visitor" && REFUSAL.test(completion.content ?? "");
        const hollow = speakable(completion.content ?? "") === "";
        if ((empty || refused || hollow || stale) && !reminded && !lastRound) {
          reminded = true;
          messages.push(
            { role: "assistant", content: completion.content },
            {
              role: "system",
              content: hollow ? SPEAK_NOTE : refused ? REFUSAL_NOTE : (stale ?? PROMISE_NOTE),
            },
          );
          continue;
        }
        reply = completion.content;
        break;
      }
      messages.push({ role: "assistant", content: null, tool_calls: completion.toolCalls });
      for (const call of completion.toolCalls) {
        const { step, content } = await this.runTool(
          call.function.name,
          call.function.arguments,
          state,
        );
        steps.push(step);
        messages.push({ role: "tool", tool_call_id: call.id, content });
      }
      reply = saidWithTools(steps, completion.toolCalls.length);
    }

    const gaveUp = input.from === "visitor" ? FALLBACK_REPLY : SILENT_REPLY;
    const spoken = reply === null ? gaveUp : speakable(withoutNotes(reply)) || SILENT_REPLY;
    const moved = steps.some(
      (s) => s.type === "tool" && s.ok && MOVING_TOOLS.has(s.name) && !STAYS(s.result),
    );
    const acted = steps.some((s) => s.type === "tool" && s.ok && MOVES.has(s.name));
    const honest =
      reply === null || input.from === "robot" ? spoken : this.checked(spoken, state, acted);
    const text = moved ? whileWalking(honest) : honest;
    if (input.from === "visitor") steps.push({ type: "reply", atMs: this.deps.now(), text });
    remember(state, said, text, whatItDid(steps));
    return { reply: text, steps };
  }
}

const shortTitle = (title: string) => (title.split(" — ")[0] ?? title).toLowerCase();

export function namesAnotherWork(venue: Venue, said: string, destination: string): boolean {
  const spoken = said.toLowerCase();
  return venue.exhibits.some((exhibit) => {
    const title = artworkById(exhibit.artworkId)?.title;
    if (!title || shortTitle(title) === shortTitle(destination)) return false;
    return spoken.includes(shortTitle(title));
  });
}

export function saidWithTools(steps: readonly TraceStep[], calls: number): string | null {
  const latest = steps.slice(-calls);
  let said: string | null = null;
  for (const step of latest) {
    if (step.type !== "tool" || !step.ok || !SAYS.has(step.name)) return null;
    const { say } = (step.arguments ?? {}) as { say?: unknown };
    const { mode, unmet, destination } = (step.result ?? {}) as {
      mode?: unknown;
      unmet?: unknown;
      destination?: unknown;
    };
    if (typeof say !== "string" || say.trim() === "" || mode === "overview" || unmet) return null;
    if (typeof destination === "string" && namesAnotherWork(museum, say, destination)) return null;
    said = say;
  }
  return said;
}

export function withoutNotes(reply: string): string {
  return reply.replace(
    /^\s*(\[robot\]|Your sensors report:|What you did:)[^.!?]*[.!?]+["”’']?\s*/i,
    "",
  );
}

const FORGETTABLE: ReadonlySet<string> = new Set([
  "get_artwork",
  "search_collection",
  "get_room_status",
  "set_expression",
]);

export function whatItDid(steps: readonly TraceStep[]): string | null {
  const done = steps.flatMap((s) =>
    s.type === "tool" && !FORGETTABLE.has(s.name)
      ? [`${s.name}(${JSON.stringify(s.arguments)}) ${s.ok ? "worked" : "failed"}`]
      : [],
  );
  return done.length > 0 ? `${DID_NOTE} ${done.join("; ")}.` : null;
}

export function remember(
  state: ConversationState,
  said: ChatMessage,
  reply: string,
  did: string | null = null,
): void {
  state.history.push(said);
  if (did) state.history.push({ role: "system", content: did });
  state.history.push({ role: "assistant", content: reply });
  state.history.splice(0, Math.max(0, state.history.length - HISTORY_MESSAGES));
}
