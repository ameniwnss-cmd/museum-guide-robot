import type { TurnResult } from "@museum/api-contract";
import { type Artwork, artworkById } from "@museum/collection";
import { museum } from "@museum/venue";

export function placeName(place: string | null): string {
  if (!place) return "Unknown";
  if (place === museum.dock.id) return "Charging dock";
  const exhibit = museum.exhibits.find((e) => e.id === place);
  const artwork = exhibit ? artworkById(exhibit.artworkId) : undefined;
  if (artwork) return artwork.title;
  return museum.rooms.find((room) => room.id === place)?.name ?? place;
}

const normalize = (text: string) =>
  text
    .toLowerCase()
    .replace(/[“”"‘’']/g, "")
    .replace(/[—–-]/g, " ")
    .replace(/\s+/g, " ");

function consulted(turn: TurnResult): number[] {
  return turn.steps.flatMap((step) => {
    if (step.type !== "tool" || !step.ok) return [];
    if (step.name === "get_artwork") {
      const id = (step.arguments as { artwork_id?: unknown }).artwork_id;
      return typeof id === "number" ? [id] : [];
    }
    if (step.name === "search_collection") {
      const results = (step.result as { results?: { artwork_id: number }[] }).results ?? [];
      return results.map((result) => result.artwork_id);
    }
    return [];
  });
}

export function sourcesOf(turn: TurnResult): Artwork[] {
  const reply = normalize(turn.reply);
  const seen = new Set<number>();
  return consulted(turn).flatMap((id) => {
    const artwork = artworkById(id);
    if (!artwork || seen.has(id)) return [];
    const core = normalize(artwork.title.split(/ \(| — |, |; /)[0] ?? artwork.title);
    if (!reply.includes(core)) return [];
    seen.add(id);
    return [artwork];
  });
}

export function actionsOf(turn: TurnResult): string[] {
  return turn.steps.flatMap((step) => {
    if (step.type !== "tool" || !step.ok) return [];
    const args = step.arguments as Record<string, unknown>;
    switch (step.name) {
      case "go_to":
        return [`Walking to ${placeName(String(args.exhibit_id))}`];
      case "call_staff":
        return ["Staff alerted"];
      case "start_tour":
        return ["Tour started"];
      case "next_stop":
        return ["Next stop"];
      case "set_time_left":
        return ["Tour shortened"];
      case "pause_tour":
        return ["Paused"];
      case "end_tour":
        return ["Tour ended"];
      case "remember_visitor":
        return ["Remembered"];
      case "set_speed":
        return [`Walking ${String(args.pace)}`];
      default:
        return [];
    }
  });
}
