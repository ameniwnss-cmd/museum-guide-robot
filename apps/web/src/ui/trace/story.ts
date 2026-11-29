import type { TraceStep } from "@museum/api-contract";
import { artworkById } from "@museum/collection";
import { placeName } from "../../guide/turn.ts";
import type { SequencedStep } from "./turns.ts";

export type Teller = "visitor" | "ami" | "action" | "problem";

export interface StoryLine {
  readonly seq: number;
  readonly atMs: number;
  readonly teller: Teller;
  readonly text: string;
}

interface Phrase {
  readonly did: string;
  readonly tried: string;
}

type Fields = Readonly<Record<string, unknown>>;

const fields = (value: unknown): Fields =>
  typeof value === "object" && value !== null ? (value as Fields) : {};

const quoted = (value: unknown) => `“${String(value ?? "")}”`;

const titleOf = (artworkId: unknown) =>
  typeof artworkId === "number" ? (artworkById(artworkId)?.title ?? "a painting") : "a painting";

const phrase = (did: string, tried: string): Phrase => ({ did, tried });

function toolPhrase(name: string, args: Fields): Phrase {
  switch (name) {
    case "search_collection":
      return phrase(`Searched the collection for ${quoted(args.query)}`, "search the collection");
    case "get_artwork":
      return phrase(`Looked up ${quoted(titleOf(args.artwork_id))}`, "look up a painting");
    case "get_room_status":
      return phrase("Checked the room sensors", "check the room sensors");
    case "start_tour":
      return phrase(
        args.all_works === true
          ? `Started a ${String(args.minutes)} minute tour of every painting`
          : `Started a ${String(args.minutes)} minute tour`,
        "start a tour",
      );
    case "next_stop":
      return phrase("Moved on to the next stop", "move on to the next stop");
    case "go_to": {
      const place = placeName(String(args.exhibit_id ?? ""));
      return phrase(`Set off towards ${place}`, `walk to ${place}`);
    }
    case "set_time_left":
      return phrase(
        `Changed the time left to ${String(args.minutes)} minutes`,
        "change the time left",
      );
    case "pause_tour":
      return phrase("Paused and waited", "pause");
    case "end_tour":
      return phrase("Ended the tour", "end the tour");
    case "remember_visitor":
      return phrase("Made a note about the visitor", "make a note about the visitor");
    case "set_speed":
      return phrase("Changed walking speed", "change walking speed");
    case "set_expression":
      return phrase("Changed facial expression", "change facial expression");
    case "call_staff":
      return phrase(
        args.reason ? `Called the staff: ${String(args.reason)}` : "Called the staff",
        "call the staff",
      );
    default:
      return phrase(`Used ${name}`, `use ${name}`);
  }
}

const EVENTS: Readonly<Record<string, string>> = {
  started: "Tour started",
  visit: "Single visit",
  moving: "Walking to",
  arrived: "Arrived at",
  held: "Stopped to listen",
  resumed: "Carried on",
  interrupted: "Was interrupted while speaking",
  continue: "Moved on after a quiet moment",
  changed: "Tour changed",
  detour: "Added a stop",
  back: "Went back one stop",
  paused: "Tour paused",
  waiting: "Waiting",
  crowded: "The room became crowded",
  finished: "Tour finished",
  ended: "Tour ended",
};

export function eventText(event: string, detail: string | null): string {
  const label = EVENTS[event] ?? event;
  if (event === "moving" || event === "arrived") return detail ? `${label} ${detail}` : label;
  if (event === "held" || event === "resumed" || event === "continue") return label;
  return detail ? `${label}: ${detail}` : label;
}

function problemText(message: string): string {
  if (/rate limit/i.test(message)) return "The language model was busy (rate limit)";
  if (/not in request\.tools|tool choice is none|tool call validation/i.test(message)) {
    return "The language model asked for an action that was not allowed";
  }
  return "Something went wrong with the language model";
}

function lineOf(step: TraceStep): { teller: Teller; text: string } | null {
  switch (step.type) {
    case "visitor":
      return { teller: "visitor", text: step.text };
    case "reply":
    case "robot":
      return { teller: "ami", text: step.text };
    case "tool": {
      const { did, tried } = toolPhrase(step.name, fields(step.arguments));
      if (!step.ok) {
        const reason = typeof step.result === "string" ? step.result.split(/\. |; /)[0] : "";
        const why = reason ? `: ${reason}` : "";
        return { teller: "problem", text: `Tried to ${tried}, but it was refused${why}` };
      }
      if (fields(step.result).moved === false) {
        return { teller: "action", text: "Kept walking to the painting already on the way" };
      }
      return { teller: "action", text: did };
    }
    case "tour":
      return { teller: "action", text: eventText(step.event, step.detail) };
    case "error":
      return { teller: "problem", text: problemText(step.message) };
    case "model":
      return null;
  }
}

export function storyOf(steps: readonly SequencedStep[]): StoryLine[] {
  return steps
    .flatMap(({ seq, step }) => {
      const line = lineOf(step);
      return line ? [{ seq, atMs: step.atMs, ...line }] : [];
    })
    .sort((a, b) => a.atMs - b.atMs || a.seq - b.seq);
}
