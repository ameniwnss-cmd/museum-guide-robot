import type { TourStop, VisitorProfile } from "@museum/api-contract";
import { artworkById } from "@museum/collection";
import { cleanText } from "@museum/knowledge";
import { speakable } from "./agent.ts";
import type { ChatModel } from "./llm.ts";
import { describeProfile } from "./tools.ts";

const FACT_CHARS = 320;
const SELF_TALK =
  /^(wait|actually|hmm|oops|sorry|let me|i need to|note)\b|\b(the id|artwork id|word count)\b/i;

const clip = (text: string) => (text.length <= FACT_CHARS ? text : `${text.slice(0, FACT_CHARS)}…`);

function facts(stop: TourStop): string {
  const artwork = artworkById(stop.artworkId);
  const about = artwork?.shortDescription ?? artwork?.description;
  return `${stop.artworkId}: "${stop.title}" by ${stop.artist ?? "an unknown artist"}, ${artwork?.date ?? "undated"}. ${about ? clip(cleanText(about)) : ""}`;
}

export function parseLines(reply: string, stops: readonly TourStop[]): Map<number, string> {
  const wanted = new Set(stops.map((s) => s.artworkId));
  const lines = new Map<number, string>();
  for (const match of reply.matchAll(/^\W*(\d+)\s*[|:]\s*(.+)$/gm)) {
    const id = Number(match[1]);
    const text = speakable(match[2] ?? "");
    const usable = text !== "" && !SELF_TALK.test(text);
    if (wanted.has(id) && usable && !lines.has(id)) lines.set(id, text);
  }
  return lines;
}

export async function writeExpress(
  model: ChatModel,
  stops: readonly TourStop[],
  words: number,
  profile: VisitorProfile | null,
): Promise<Map<number, string>> {
  const about = profile ? describeProfile(profile) : null;
  const { content } = await model.complete(
    [
      {
        role: "system",
        content: [
          "You are Ami, a warm guide robot giving a brisk tour out loud. Write what you say at each work, in the order given.",
          `Write exactly one line per work, formatted as: id|text. Each text has at most ${words} words, names the work or its artist naturally, and gives one vivid thing to look at or know. Vary the openings so it flows like one tour. No questions, no markdown.`,
          "Use only the facts given.",
          about,
        ]
          .filter(Boolean)
          .join(" "),
      },
      { role: "user", content: stops.map(facts).join("\n") },
    ],
    [],
    "speak",
  );
  return parseLines(content ?? "", stops);
}
