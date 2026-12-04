import type { HistoryPoint } from "@museum/api-contract";

export interface Sample {
  readonly ts: number;
  readonly value: number;
}

export function samples(points: readonly HistoryPoint[], key: string, fromMs: number): Sample[] {
  return points.flatMap((p) => {
    const value = p.values[key];
    return typeof value === "number" && p.ts >= fromMs ? [{ ts: p.ts, value }] : [];
  });
}

export function segments(list: readonly Sample[], maxGapMs: number): Sample[][] {
  const result: Sample[][] = [];
  let previous: Sample | undefined;
  for (const sample of list) {
    const current = result.at(-1);
    if (current && previous && sample.ts - previous.ts <= maxGapMs) current.push(sample);
    else result.push([sample]);
    previous = sample;
  }
  return result;
}

export function extent(values: readonly number[], limits: readonly number[]): [number, number] {
  const all = [...values, ...limits];
  const low = Math.min(...all);
  const high = Math.max(...all);
  const pad = (high - low) * 0.1 || 1;
  return [low >= 0 ? Math.max(0, low - pad) : low - pad, high + pad];
}

export function nearest(list: readonly Sample[], ts: number): Sample | undefined {
  let best: Sample | undefined;
  for (const sample of list) {
    if (!best || Math.abs(sample.ts - ts) < Math.abs(best.ts - ts)) best = sample;
  }
  return best;
}
