import type { TourPlan, TourStop } from "@museum/api-contract";
import type { Point } from "@museum/venue";

export const MOVE_MINUTES = 0.25;
export const MIN_STOP_MINUTES = 0.4;
export const MAX_STOP_MINUTES = 4;
export const DEFAULT_STOP_MINUTES = 2;
export const WORDS_PER_MINUTE = 150;
export const TALK_SHARE = 0.7;
export const MIN_WORDS = 35;
export const MAX_WORDS = 220;

export interface TourCandidate {
  artworkId: number;
  title: string;
  artist: string | null;
  exhibitId: string;
  at: Point;
}

export interface TourRequest {
  candidates: readonly TourCandidate[];
  start: Point | null;
  minutes: number;
  wanted?: number;
}

export function estimateMinutes(stops: readonly { minutes: number }[]): number {
  return stops.reduce((sum, stop) => sum + stop.minutes + MOVE_MINUTES, 0);
}

export function stopMinutes(minutes: number, stops: number): number {
  if (stops <= 0) return DEFAULT_STOP_MINUTES;
  const share = (minutes - stops * MOVE_MINUTES) / stops;
  return Math.min(MAX_STOP_MINUTES, Math.max(MIN_STOP_MINUTES, share));
}

export function talkWords(stopMinutes: number): number {
  const words = Math.round(stopMinutes * WORDS_PER_MINUTE * TALK_SHARE);
  return Math.min(MAX_WORDS, Math.max(MIN_WORDS, words));
}

export function stopsThatFit(minutes: number, available: number): number {
  const fit = Math.floor(minutes / (MIN_STOP_MINUTES + MOVE_MINUTES));
  return Math.max(1, Math.min(available, fit));
}

const gap = (a: Point, b: Point) => Math.hypot(a.x - b.x, a.y - b.y);

function walkOrder(start: Point | null, chosen: readonly TourCandidate[]): TourCandidate[] {
  const remaining = [...chosen];
  const order: TourCandidate[] = [];
  let here = start;
  while (remaining.length > 0) {
    let best = 0;
    if (here) {
      const from = here;
      remaining.forEach((candidate, i) => {
        if (gap(from, candidate.at) < gap(from, remaining[best]?.at ?? candidate.at)) best = i;
      });
    }
    const [next] = remaining.splice(best, 1);
    if (!next) break;
    order.push(next);
    here = next.at;
  }
  return order;
}

export const stopOf = (candidate: TourCandidate, minutes: number): TourStop => ({
  artworkId: candidate.artworkId,
  title: candidate.title,
  artist: candidate.artist,
  exhibitId: candidate.exhibitId,
  minutes,
});

export function planTour(request: TourRequest): TourPlan {
  const seen = new Set<number>();
  const unique = request.candidates.filter((c) => !seen.has(c.artworkId) && seen.add(c.artworkId));
  const wanted = request.wanted ?? 0;
  const fits = stopsThatFit(request.minutes, unique.length);
  const count =
    wanted > 0
      ? Math.min(fits, Math.max(wanted, Math.ceil(request.minutes / UNHURRIED_MINUTES)))
      : fits;
  const each = stopMinutes(request.minutes, count);
  const first = unique.slice(0, Math.min(count, wanted));
  const then = walkOrder(first.at(-1)?.at ?? request.start, unique.slice(first.length, count));
  const stops = [...first, ...then].map((c) => stopOf(c, each));
  return { stops, minutes: estimateMinutes(stops), current: 0 };
}

export const EXPRESS_SPEED_MPS = 1.4;
export const EXPRESS_START_S = 1.5;
export const MIN_EXPRESS_WORDS = 12;
export const MAX_EXPRESS_WORDS = 90;
export const MAX_LINE_WORDS = 55;
export const UNHURRIED_MINUTES = 1.5;
export const OVERVIEW_SHARE = 0.9;

const legMetres = (a: Point, b: Point) => Math.abs(a.x - b.x) + Math.abs(a.y - b.y);

export function shortestWalk(
  start: Point | null,
  works: readonly TourCandidate[],
): { order: TourCandidate[]; metres: number } {
  let best: { order: TourCandidate[]; metres: number } = { order: [], metres: Infinity };
  const visit = (
    here: Point | null,
    left: readonly TourCandidate[],
    done: TourCandidate[],
    metres: number,
  ) => {
    if (metres >= best.metres) return;
    if (left.length === 0) {
      best = { order: done, metres };
      return;
    }
    for (const next of left) {
      visit(
        next.at,
        left.filter((w) => w !== next),
        [...done, next],
        metres + (here ? legMetres(here, next.at) : 0),
      );
    }
  };
  visit(start, works, [], 0);
  return best;
}

export type WholeRoom =
  | { readonly kind: "express"; readonly plan: TourPlan }
  | { readonly kind: "unhurried"; readonly plan: TourPlan }
  | { readonly kind: "overview"; readonly minutesNeeded: number; readonly words: number };

export function planWholeRoom(request: TourRequest, speedMps = EXPRESS_SPEED_MPS): WholeRoom {
  const { order, metres } = shortestWalk(request.start, request.candidates);
  const count = Math.max(1, order.length);
  const walkingS = metres / speedMps + count * EXPRESS_START_S;
  const secondsPerWord = 60 / WORDS_PER_MINUTE;
  const words = Math.floor((request.minutes * 60 - walkingS) / count / secondsPerWord);
  if (words < MIN_EXPRESS_WORDS) {
    const needed = walkingS + count * MIN_EXPRESS_WORDS * secondsPerWord;
    return {
      kind: "overview",
      minutesNeeded: Math.ceil((needed / 60) * 2) / 2,
      words: Math.round(request.minutes * WORDS_PER_MINUTE * OVERVIEW_SHARE),
    };
  }
  const each = stopMinutes(request.minutes, count);
  if (words > MAX_EXPRESS_WORDS) {
    const stops = order.map((c) => stopOf(c, each));
    return { kind: "unhurried", plan: { stops, minutes: estimateMinutes(stops), current: 0 } };
  }
  const minutes = (words * secondsPerWord) / 60;
  return {
    kind: "express",
    plan: {
      stops: order.map((c) => stopOf(c, minutes)),
      minutes: request.minutes,
      current: 0,
      express: true,
      words: Math.min(words, MAX_LINE_WORDS),
      speedMps,
    },
  };
}
