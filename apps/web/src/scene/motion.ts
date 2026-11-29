import type { Point } from "@museum/venue";

export const RENDER_DELAY_MS = 300;
const SNAP_DISTANCE = 4;
const KEPT_SAMPLES = 8;

interface Sample extends Point {
  readonly atMs: number;
}

export class Track {
  private samples: Sample[] = [];

  push(point: Point, atMs: number): void {
    const last = this.samples.at(-1);
    if (last && Math.hypot(point.x - last.x, point.y - last.y) > SNAP_DISTANCE) this.samples = [];
    this.samples.push({ x: point.x, y: point.y, atMs });
    if (this.samples.length > KEPT_SAMPLES) this.samples.shift();
  }

  at(nowMs: number): Point | null {
    const time = nowMs - RENDER_DELAY_MS;
    const first = this.samples[0];
    const last = this.samples.at(-1);
    if (!first || !last) return null;
    if (time <= first.atMs) return { x: first.x, y: first.y };
    if (time >= last.atMs) return { x: last.x, y: last.y };
    const next = this.samples.findIndex((sample) => sample.atMs >= time);
    const a = this.samples[next - 1] as Sample;
    const b = this.samples[next] as Sample;
    const t = (time - a.atMs) / (b.atMs - a.atMs);
    return { x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t };
  }
}

export function easing(rate: number, seconds: number): number {
  return 1 - Math.exp(-rate * seconds);
}

export function turnToward(from: number, to: number, amount: number): number {
  const difference = Math.atan2(Math.sin(to - from), Math.cos(to - from));
  return from + difference * amount;
}
