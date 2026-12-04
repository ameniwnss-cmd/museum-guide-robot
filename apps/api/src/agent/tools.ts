import {
  type Alert,
  type AlertSeverity,
  bandSeverity,
  type CommandRecord,
  type CommandRequest,
  type DeviceView,
  PAINTING_LIMITS,
  type TourPlan,
  type TourState,
  type VisitorProfile,
} from "@museum/api-contract";
import { artworkById } from "@museum/collection";
import { cleanText } from "@museum/knowledge";
import { Floor, type Venue } from "@museum/venue";
import { z } from "zod";
import type { KnowledgeSearch } from "../knowledge/search.ts";
import { toAnswer } from "../knowledge/search.ts";
import { type TourControl, TourError } from "../tour/director.ts";
import type { ToolSpec } from "./llm.ts";
import {
  DEFAULT_STOP_MINUTES,
  EXPRESS_SPEED_MPS,
  planTour,
  planWholeRoom,
  type TourCandidate,
  talkWords,
} from "./tour.ts";

export interface AgentWorld {
  readonly venue: Venue;
  knowledge(): KnowledgeSearch | null;
  devices(): DeviceView[];
  openAlerts(): Alert[];
  issueCommand(deviceId: string, request: CommandRequest): Promise<CommandRecord>;
  callStaff(
    robotId: string,
    roomId: string | null,
    reason: string,
    severity: AlertSeverity,
  ): Promise<Alert>;
  readonly tours?: TourControl;
}

export interface AgentSession {
  readonly id: string;
  readonly robotId: string;
  tour: TourPlan | null;
  profile: VisitorProfile;
}

export const MAX_NOTES = 6;
export const MAX_LIKED = 8;

export const emptyProfile = (): VisitorProfile => ({
  audience: "general",
  liked: [],
  notes: [],
  brief: false,
});

export function describeProfile(profile: VisitorProfile): string | null {
  const parts: string[] = [];
  if (profile.audience === "children") parts.push("You are talking with a child: keep it simple.");
  if (profile.audience === "expert") parts.push("The visitor knows art history well.");
  if (profile.brief) {
    parts.push(
      "They asked you to talk less: answer in one short sentence and present each work very briefly.",
    );
  }
  if (profile.liked.length > 0) {
    parts.push(
      `Works they liked: ${profile.liked.map((w) => `"${w.title}"${w.artist ? ` by ${w.artist}` : ""}`).join(", ")}.`,
    );
  }
  if (profile.notes.length > 0) parts.push(`Notes: ${profile.notes.join("; ")}.`);
  return parts.length > 0 ? `What you know about this visitor: ${parts.join(" ")}` : null;
}

export interface ToolContext {
  readonly world: AgentWorld;
  readonly session: AgentSession;
}

export class ToolError extends Error {}

interface Tool<S extends z.ZodType> {
  name: string;
  description: string;
  parameters: S;
  run(args: z.infer<S>, context: ToolContext): Promise<unknown>;
}

const tool = <S extends z.ZodType>(definition: Tool<S>) => definition;

export const SEARCH_RESULTS = 3;
const EXCERPT_CHARS = 450;
const DESCRIPTION_CHARS = 1400;
export const STAFF_CALL_FRESH_MS = 30 * 60_000;
const BUSY_RATIO = 0.7;
const TOUR_CANDIDATES = 10;

export const PACES = { slow: 0.6, normal: 1, fast: 1.4 } as const;
export const BUSY_SPEED_MPS = 1;

const clip = (text: string, max: number) =>
  text.length <= max ? text : `${text.slice(0, max).replace(/\s+\S*$/, "")}…`;

function robotOf(context: ToolContext) {
  const robot = context.world.devices().find((d) => d.id === context.session.robotId);
  if (robot?.kind !== "robot") throw new ToolError(`robot ${context.session.robotId} is unknown`);
  return robot;
}

const floors = new WeakMap<Venue, Floor>();
export function floorOf(venue: Venue): Floor {
  let floor = floors.get(venue);
  if (!floor) {
    floor = new Floor(venue);
    floors.set(venue, floor);
  }
  return floor;
}

const WALLS = { n: "north", e: "east", s: "south", w: "west" } as const;

export function whereIs(venue: Venue, artworkId: number) {
  const exhibit = floorOf(venue).exhibitFor(artworkId);
  if (exhibit) {
    return {
      on_view_here: true,
      exhibit_id: exhibit.id,
      where: `in this room, on the ${WALLS[exhibit.wall]} wall`,
    };
  }
  return { on_view_here: false, exhibit_id: null, where: "not in this room" };
}

export function placeLabel(venue: Venue, place: string | null): string {
  if (!place) return "unknown";
  if (place === venue.dock.id) return "at its charging dock";
  const exhibit = floorOf(venue).exhibit(place);
  const artwork = exhibit ? artworkById(exhibit.artworkId) : undefined;
  if (artwork) return `in front of "${artwork.title}"`;
  return "walking in the room";
}

function crowding(visitors: number, capacity: number) {
  if (visitors >= capacity) return "crowded";
  if (visitors >= capacity * BUSY_RATIO) return "busy";
  return "quiet";
}

function average(values: readonly number[]) {
  return values.length === 0 ? null : values.reduce((a, b) => a + b, 0) / values.length;
}

const worst = (levels: (AlertSeverity | null)[]) =>
  levels.includes("critical") ? "critical" : levels.includes("warning") ? "warning" : "ok";

function highestRisk(devices: readonly DeviceView[], roomId: string): string | null {
  const risks = devices.flatMap((d) =>
    d.kind === "artwork" && d.roomId === roomId && d.risk !== null ? [d.risk] : [],
  );
  return risks.length === 0 ? null : `${Math.round(Math.max(...risks) * 100)}%`;
}

export function liveStatus(world: AgentWorld, robotId: string): string {
  const robot = world.devices().find((d) => d.id === robotId);
  const where =
    robot?.kind === "robot"
      ? `You are ${placeLabel(world.venue, robot.place)}${robot.connectivity === "online" ? "" : " and offline"}.`
      : "";
  const rooms = roomStatuses(world).map((room) => {
    const people =
      room.visitors === null
        ? "visitor count unknown"
        : `${room.visitors} visitors, room for ${room.capacity} (${room.crowding})`;
    const alerts = room.alerts.length > 0 ? `; alerts: ${room.alerts.join("; ")}` : "";
    return `${room.name}: ${people}${alerts}.`;
  });
  return `Live status: ${[where, ...rooms].filter(Boolean).join(" ")}`;
}

export function factsHere(world: AgentWorld, robotId: string): string | null {
  const robot = world.devices().find((d) => d.id === robotId);
  if (robot?.kind !== "robot" || !robot.place) return null;
  const exhibit = floorOf(world.venue).exhibit(robot.place);
  const artwork = exhibit ? artworkById(exhibit.artworkId) : undefined;
  const text = artwork?.description ?? artwork?.shortDescription;
  if (!artwork || !text) return null;
  return `Catalogue facts about "${artwork.title}" by ${artwork.artist ?? "an unknown artist"} (${artwork.date ?? "undated"}), in front of you: ${clip(cleanText(text), DESCRIPTION_CHARS)} Describe only what these facts mention; do not add people, objects, colours or stories they leave out.`;
}

export function roomStatuses(world: AgentWorld) {
  const devices = world.devices();
  const now = Date.now();
  const alerts = world
    .openAlerts()
    .filter((a) => a.kind !== "staff-call" || now - a.raisedMs < STAFF_CALL_FRESH_MS);
  return world.venue.rooms
    .filter((room) => room.public)
    .map((room) => {
      const nodes = devices.filter((d) => d.kind === "room" && d.roomId === room.id);
      const node =
        nodes.find((d) => d.connectivity === "online" && d.telemetry !== null) ?? nodes[0];
      const visitors = node?.kind === "room" ? (node.telemetry?.visitors ?? null) : null;
      const readings = devices.flatMap((d) =>
        d.kind === "artwork" && d.roomId === room.id && d.telemetry ? [d.telemetry] : [],
      );
      const temperature = average(readings.map((r) => r.temperatureC));
      const humidity = average(readings.map((r) => r.humidityPct));
      const lux = average(readings.map((r) => r.lux));
      return {
        room_id: room.id,
        name: room.name,
        theme: room.theme,
        visitors,
        capacity: room.capacity,
        crowding: visitors === null ? "unknown" : crowding(visitors, room.capacity),
        climate:
          temperature === null || humidity === null || lux === null
            ? null
            : {
                temperature_c: Math.round(temperature * 10) / 10,
                humidity_pct: Math.round(humidity),
                lux: Math.round(lux),
                status: worst([
                  bandSeverity(temperature, PAINTING_LIMITS.temperature),
                  bandSeverity(humidity, PAINTING_LIMITS.humidity),
                  bandSeverity(lux, PAINTING_LIMITS.light),
                ]),
              },
        risk_next_2h: highestRisk(devices, room.id),
        alerts: alerts.filter((a) => a.roomId === room.id).map((a) => a.message),
      };
    });
}

function tourCandidates(venue: Venue, ids: readonly number[]): TourCandidate[] {
  const floor = floorOf(venue);
  return ids.flatMap((id) => {
    const artwork = artworkById(id);
    const exhibit = floor.exhibitFor(id);
    return artwork && exhibit
      ? [
          {
            artworkId: artwork.id,
            title: artwork.title,
            artist: artwork.artist,
            exhibitId: exhibit.id,
            at: floor.place(exhibit.id),
          },
        ]
      : [];
  });
}

export async function planFor(
  world: AgentWorld,
  startPlace: string | null,
  chosen: readonly number[],
  interests: string | undefined,
  minutes: number,
): Promise<TourPlan> {
  const floor = floorOf(world.venue);
  const knowledge = world.knowledge();
  const matched =
    interests && knowledge
      ? (await knowledge.search(interests, { mode: "hybrid", limit: TOUR_CANDIDATES * 2 })).map(
          (p) => p.artworkId,
        )
      : [];
  const highlights = world.venue.exhibits
    .map((exhibit) => exhibit.artworkId)
    .sort((a, b) => Number(artworkById(b)?.highlight) - Number(artworkById(a)?.highlight));
  return planTour({
    candidates: tourCandidates(world.venue, [...chosen, ...matched, ...highlights]),
    wanted: new Set(chosen).size,
    start: startPlace && floor.isPlace(startPlace) ? floor.place(startPlace) : null,
    minutes,
  });
}

function ready(robot: ReturnType<typeof robotOf>) {
  if (robot.connectivity !== "online") throw new ToolError("the robot is offline");
  if (robot.telemetry?.state === "emergency-stop") {
    throw new ToolError("the emergency stop is pressed; staff must release it");
  }
}

function toursOf(context: ToolContext): TourControl {
  const tours = context.world.tours;
  if (!tours) throw new ToolError("guided tours are not available");
  return tours;
}

function guarded<T>(run: () => T): T {
  try {
    return run();
  } catch (error) {
    if (error instanceof TourError) throw new ToolError(error.message);
    throw error;
  }
}

export function tourStep(state: { phase: string; plan: TourPlan; problem?: string | null }) {
  const { plan } = state;
  const stop = plan.stops[plan.current];
  const position = `stop ${plan.current + 1} of ${plan.stops.length}`;
  const work = stop ? `"${stop.title}"` : "no work";
  const later = plan.stops.slice(plan.current + 1).map((s) => s.title);
  const upcoming =
    later.length > 0 ? ` Still to come: ${later.join(", ")}.` : " It is the last stop.";
  const now =
    state.phase === "finished"
      ? "The tour has ended and the robot is going back to its dock. Say goodbye in one sentence."
      : state.phase === "walking"
        ? `You are now walking to ${work} (${position}).${upcoming} Say only a few words; you present it when your sensors report that you have arrived.`
        : state.phase === "paused"
          ? `The tour is paused at ${position}, ${work}. It continues when the visitor is ready.`
          : state.phase === "waiting"
            ? `The tour is on hold at ${position}: ${state.problem ?? "the robot cannot move"}.`
            : `You are at ${position}, ${work}.${upcoming}`;
  return { phase: state.phase, now };
}

const isBusy = (world: AgentWorld) =>
  roomStatuses(world).some((room) => room.crowding === "busy" || room.crowding === "crowded");

function seenOn(state: TourState | null, place: string | null): number[] {
  if (!state) return [];
  const { stops, current } = state.plan;
  const there = state.phase !== "walking" && stops[current]?.exhibitId === place;
  const reached = there ? current + 1 : current;
  return stops.slice(0, reached).map((stop) => stop.artworkId);
}

function wholeRoom(context: ToolContext, minutes: number, place: string | null) {
  const { world, session } = context;
  const tours = toursOf(context);
  const floor = floorOf(world.venue);
  const seen = seenOn(tours.state(session.id), place);
  const ids = world.venue.exhibits.map((e) => e.artworkId).filter((id) => !seen.includes(id));
  if (ids.length === 0) throw new ToolError("the visitor has already seen every work");
  const result = planWholeRoom(
    {
      candidates: tourCandidates(world.venue, ids),
      start: place && floor.isPlace(place) ? floor.place(place) : null,
      minutes,
    },
    isBusy(world) ? BUSY_SPEED_MPS : EXPRESS_SPEED_MPS,
  );
  if (result.kind === "overview") {
    tours.cancel(session.id);
    session.tour = null;
    const titles = ids.map((id) => `"${artworkById(id)?.title}"`).join(", ");
    return {
      mode: "overview",
      now: `Walking to these ${ids.length} works takes about ${result.minutesNeeded} minutes, so you stay where you are. In this same reply: say in a few words that ${minutes} minute(s) is too short to walk to them all, then introduce each one in a single short sentence with its artist, from the work cards: ${titles}. Use about ${result.words} words in total, and end by offering to walk to their favourite.`,
    };
  }
  session.tour = result.plan;
  const state = guarded(() => tours.start(session.id, session.robotId, result.plan));
  return {
    mode: result.kind === "express" ? "express tour of every work" : "tour of every work",
    minutes,
    ...tourStep(state),
    ...(result.kind === "express"
      ? {
          now: `You are now walking to the first of ${ids.length} works; you say a sentence or two at each and keep moving. Tell the visitor in one short sentence that you will show them all ${ids.length} in about ${minutes} minutes at a brisk pace.`,
        }
      : {}),
  };
}

function everyWork(venue: Venue, plan: TourPlan): boolean {
  return plan.stops.length >= venue.exhibits.length;
}

async function command(context: ToolContext, request: CommandRequest) {
  const record = await context.world.issueCommand(context.session.robotId, request);
  return { command: request.action, status: record.status };
}

function inRoom(venue: Venue, artworkId: number) {
  const artwork = artworkById(artworkId);
  const exhibit = floorOf(venue).exhibitFor(artworkId);
  if (!artwork || !exhibit) throw new ToolError(`artwork ${artworkId} is not in this room`);
  return { artwork, exhibit };
}

export function buildTools(venue: Venue) {
  const places = [...venue.exhibits.map((exhibit) => exhibit.id), venue.dock.id];

  return [
    tool({
      name: "search_collection",
      description:
        "Search the works you know: the eight in this room and some that are not here. Each result says whether it is on view in this room. Always returns the closest passages, even when none is what the visitor means.",
      parameters: z.object({
        query: z.string().min(1).describe("What to look for, in plain words"),
      }),
      async run({ query }, { world }) {
        const knowledge = world.knowledge();
        if (!knowledge) throw new ToolError("the collection index is still loading");
        const answer = toAnswer(query, await knowledge.search(query, { limit: 8 }));
        const seen = new Set<number>();
        const results = answer.hits
          .filter((hit) => !seen.has(hit.artworkId) && seen.add(hit.artworkId))
          .slice(0, SEARCH_RESULTS)
          .map((hit) => ({
            artwork_id: hit.artworkId,
            title: hit.title,
            artist: hit.artist,
            ...whereIs(venue, hit.artworkId),
            excerpt: clip(hit.excerpt, EXCERPT_CHARS),
          }));
        return { results };
      },
    }),
    tool({
      name: "get_artwork",
      description: "Full catalogue details of one artwork by its id.",
      parameters: z.object({ artwork_id: z.int().positive() }),
      async run({ artwork_id }) {
        const artwork = artworkById(artwork_id);
        if (!artwork) throw new ToolError(`artwork ${artwork_id} is not in the collection`);
        const text = artwork.description ?? artwork.shortDescription;
        return {
          title: artwork.title,
          artist: artwork.artistDisplay,
          date: artwork.date,
          medium: artwork.medium,
          dimensions: artwork.dimensions,
          style: artwork.style,
          ...whereIs(venue, artwork.id),
          description: text ? clip(cleanText(text), DESCRIPTION_CHARS) : null,
        };
      },
    }),
    tool({
      name: "get_room_status",
      description:
        "Live state of the room from the sensors: visitors, crowding, climate, the predicted risk of the climate leaving the safe range within 2 hours, open alerts, and where you are.",
      parameters: z.object({}),
      async run(_args, context) {
        const robot = robotOf(context);
        return {
          robot: {
            at: placeLabel(venue, robot.place),
            state: robot.telemetry?.state ?? "unknown",
            battery_pct: robot.telemetry?.batteryPct ?? null,
          },
          rooms: roomStatuses(context.world),
          tour: context.world.tours?.state(context.session.id)
            ? tourStep(context.world.tours.state(context.session.id) as TourState).now
            : null,
        };
      },
    }),
    tool({
      name: "start_tour",
      description:
        "Start a guided tour, or replace the one in progress with a different one. Set all_works to true when the visitor wants to see everything, however little time they have. Otherwise pass the works they love, or leave them out to choose for them.",
      parameters: z.object({
        minutes: z.number().min(0.5).max(120).describe("Time the visitor has, in minutes"),
        artwork_ids: z
          .array(z.int().positive())
          .max(8)
          .optional()
          .describe("Works from this room in the visitor's order of preference"),
        all_works: z.boolean().optional().describe("The visitor wants every work in the room"),
        say: z
          .string()
          .max(200)
          .optional()
          .describe("What you tell the visitor as you do it, one short sentence"),
        interests: z.string().max(200).optional().describe("What the visitor likes, if known"),
      }),
      async run({ minutes, artwork_ids, all_works, interests }, context) {
        const tours = toursOf(context);
        const robot = robotOf(context);
        ready(robot);
        for (const id of artwork_ids ?? []) inRoom(venue, id);
        const everything = (artwork_ids?.length ?? 0) >= venue.exhibits.length;
        if (all_works || everything) return wholeRoom(context, minutes, robot.place);
        const plan = await planFor(
          context.world,
          robot.place,
          artwork_ids ?? [],
          interests,
          minutes,
        );
        context.session.tour = plan;
        const state = guarded(() => tours.start(context.session.id, context.session.robotId, plan));
        const first = plan.stops[0];
        const unmet = (artwork_ids ?? []).flatMap((id) =>
          plan.stops.some((stop) => stop.artworkId === id) ? [] : [artworkById(id)?.title ?? ""],
        );
        return {
          started: true,
          minutes: Math.round(plan.minutes * 10) / 10,
          ...(unmet.length > 0
            ? { unmet: `There is not enough time for ${unmet.join(", ")}; tell the visitor.` }
            : {}),
          stops: plan.stops.map((stop) => stop.title),
          words_per_work: first ? talkWords(first.minutes) : null,
          ...tourStep(state),
        };
      },
    }),
    tool({
      name: "next_stop",
      description:
        "Move on to the next work of the tour, or finish the tour after the last one. Only when the visitor wants to move on or your sensors ask you to.",
      parameters: z.object({
        say: z
          .string()
          .max(200)
          .optional()
          .describe("What you tell the visitor as you do it, one short sentence"),
      }),
      async run(_args, context) {
        const tours = toursOf(context);
        const heading = tours.heading(context.session.id);
        if (heading) {
          return {
            moved: false,
            unmet: `You have not reached "${heading}" yet: you are on your way there, and it is their next work. Say in one short sentence that you are taking them to it now, and name no other work.`,
          };
        }
        const running = tours.state(context.session.id);
        if (!running) {
          throw new ToolError(
            "no tour is in progress. To take the visitor to another painting, call go_to with one they have not just seen",
          );
        }
        if (running.plan.current >= running.plan.stops.length - 1) {
          throw new ToolError(
            "no work is left on the tour. Unless the visitor wants to stop, say this was the last one and ask what they would like to see next",
          );
        }
        const state = guarded(() => tours.act(context.session.id, "continue", true));
        return { ...tourStep(state), destination: state.plan.stops[state.plan.current]?.title };
      },
    }),
    tool({
      name: "go_to",
      description:
        "Walk to a work in this room right now (its exhibit_id), during a tour or not, or back to the robot bay. Only when the visitor asks to go or accepts your offer, never just because they asked about a work. During a tour the work becomes the next stop.",
      parameters: z.object({
        exhibit_id: z.enum(places as [string, ...string[]]),
        say: z
          .string()
          .max(200)
          .optional()
          .describe("What you tell the visitor as you do it, one short sentence"),
      }),
      async run({ exhibit_id }, context) {
        ready(robotOf(context));
        const tours = context.world.tours;
        if (exhibit_id === venue.dock.id) {
          if (tours?.state(context.session.id)) {
            throw new ToolError("a tour is in progress; call end_tour instead");
          }
          return { ...(await command(context, { action: "dock" })), destination: exhibit_id };
        }
        const exhibit = venue.exhibits.find((e) => e.id === exhibit_id);
        const artwork = exhibit ? artworkById(exhibit.artworkId) : undefined;
        if (!exhibit || !artwork) throw new ToolError(`${exhibit_id} is not a work in this room`);
        if (!tours) {
          return {
            ...(await command(context, { action: "move-to", target: exhibit_id })),
            destination: exhibit_id,
          };
        }
        const stop = {
          artworkId: artwork.id,
          title: artwork.title,
          artist: artwork.artist,
          exhibitId: exhibit.id,
          minutes: DEFAULT_STOP_MINUTES,
        };
        return tourStep(
          guarded(() => tours.goTo(context.session.id, context.session.robotId, stop)),
        );
      },
    }),
    tool({
      name: "set_time_left",
      description:
        "The visitor has more or less time: change how many minutes are left for the tour in progress.",
      parameters: z.object({ minutes: z.number().min(0.5).max(120) }),
      async run({ minutes }, context) {
        const current = toursOf(context).state(context.session.id);
        const left = current?.plan.stops.slice(current.plan.current + 1).length ?? 0;
        if (current?.plan.express || (current && everyWork(venue, current.plan) && left > 0)) {
          return wholeRoom(context, minutes, robotOf(context).place);
        }
        const result = guarded(() => toursOf(context).timeLeft(context.session.id, minutes));
        const stop = result.state.plan.stops[result.state.plan.current];
        return {
          ...tourStep(result.state),
          removed: result.removed,
          words_per_work: stop ? talkWords(stop.minutes) : null,
        };
      },
    }),
    tool({
      name: "pause_tour",
      description: "Stop and wait where you are, for example when the visitor wants to linger.",
      parameters: z.object({}),
      async run(_args, context) {
        if (context.world.tours?.state(context.session.id)) {
          return tourStep(guarded(() => toursOf(context).act(context.session.id, "pause", true)));
        }
        return command(context, { action: "stop" });
      },
    }),
    tool({
      name: "end_tour",
      description:
        "End the tour in progress; you then go back to the robot bay. Only when the visitor wants to stop or finish, never because they asked to move on.",
      parameters: z.object({
        say: z
          .string()
          .max(200)
          .optional()
          .describe("What you tell the visitor as you do it, one short sentence"),
      }),
      async run(_args, context) {
        const tours = context.world.tours;
        if (tours?.state(context.session.id)) {
          return tourStep(guarded(() => tours.act(context.session.id, "end", true)));
        }
        ready(robotOf(context));
        tours?.cancel(context.session.id);
        return {
          ...(await command(context, { action: "dock" })),
          note: "There was no guided tour; you are now heading to the robot bay.",
          destination: venue.dock.id,
        };
      },
    }),
    tool({
      name: "remember_visitor",
      description:
        "Remember something about the visitor: who is listening (children or an expert), that you talk too much for them, a work they liked, or a short note such as an interest. Not for how much time they have: that is set_time_left or start_tour.",
      parameters: z.object({
        audience: z.enum(["general", "children", "expert"]).optional(),
        wants_short_answers: z.boolean().optional(),
        liked_artwork_id: z.int().positive().optional(),
        note: z.string().min(3).max(120).optional(),
      }),
      async run({ audience, wants_short_answers, liked_artwork_id, note }, context) {
        const profile = context.session.profile;
        if (audience) profile.audience = audience;
        if (wants_short_answers !== undefined) profile.brief = wants_short_answers;
        if (liked_artwork_id !== undefined) {
          const artwork = artworkById(liked_artwork_id);
          if (!artwork) throw new ToolError(`artwork ${liked_artwork_id} is not in the collection`);
          if (!profile.liked.some((w) => w.artworkId === artwork.id)) {
            profile.liked = [
              ...profile.liked,
              { artworkId: artwork.id, title: artwork.title, artist: artwork.artist },
            ].slice(-MAX_LIKED);
          }
        }
        if (note && !profile.notes.includes(note)) {
          profile.notes = [...profile.notes, note].slice(-MAX_NOTES);
        }
        return { remembered: true, profile };
      },
    }),
    tool({
      name: "set_speed",
      description:
        "Walk slower or faster when the visitor asks. In a busy room you keep to a safe speed whatever they ask.",
      parameters: z.object({ pace: z.enum(["slow", "normal", "fast"]) }),
      async run({ pace }, context) {
        ready(robotOf(context));
        const wanted = PACES[pace];
        const speed = isBusy(context.world) ? Math.min(wanted, BUSY_SPEED_MPS) : wanted;
        const result = await command(context, { action: "set-speed", metresPerSecond: speed });
        return {
          ...result,
          metres_per_second: speed,
          note:
            speed < wanted
              ? "The room is busy, so you keep to a safe walking speed; tell the visitor why."
              : null,
        };
      },
    }),
    tool({
      name: "call_staff",
      description:
        "Alert museum staff: medical problems, lost children, damage or risk to an artwork, or anyone in real danger. Not for requests you simply refuse.",
      parameters: z.object({
        reason: z.string().min(3).max(200),
        urgent: z.boolean(),
      }),
      async run({ reason, urgent }, context) {
        const robot = robotOf(context);
        const alert = await context.world.callStaff(
          robot.id,
          robot.place
            ? (floorOf(venue).roomAt(floorOf(venue).place(robot.place))?.id ?? null)
            : null,
          reason,
          urgent ? "critical" : "warning",
        );
        const tours = context.world.tours;
        const paused = tours?.state(context.session.id)
          ? guarded(() => tours.act(context.session.id, "pause", true)).phase === "paused"
          : false;
        return { alerted: true, alert_id: alert.id, tour_paused: paused };
      },
    }),
  ];
}

export type AgentTool = ReturnType<typeof buildTools>[number];

export function toolSpecs(tools: readonly AgentTool[]): ToolSpec[] {
  return tools.map((t) => {
    const { $schema: _schema, ...parameters } = z.toJSONSchema(t.parameters) as Record<
      string,
      unknown
    >;
    return { type: "function", function: { name: t.name, description: t.description, parameters } };
  });
}
