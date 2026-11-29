import {
  features,
  inBand,
  type RiskScorer,
  type Sample,
  WINDOW_MINUTES,
} from "@museum/conservation";

export const MINUTE_MS = 60_000;
export const MAX_MISSING_MINUTES = 3;
export const CLEAR_RATIO = 0.7;
export const HIGH_RISK = 0.3;
const KEEP_MINUTES = WINDOW_MINUTES + 10;

export interface ArtworkReading {
  ts: number;
  temperatureC: number;
  humidityPct: number;
  lux: number;
}

export interface Risk {
  deviceId: string;
  roomId: string;
  probability: number;
  minute: number;
  inBand: boolean;
}

interface Bucket {
  temperatureC: number;
  humidityPct: number;
  lux: number;
  visitors: number;
  count: number;
}

const average = (bucket: Bucket): Sample => ({
  temperatureC: bucket.temperatureC / bucket.count,
  humidityPct: bucket.humidityPct / bucket.count,
  lux: bucket.lux / bucket.count,
  visitors: bucket.visitors / bucket.count,
});

export function fillWindow(buckets: ReadonlyMap<number, Bucket>, last: number): Sample[] | null {
  const first = last - WINDOW_MINUTES;
  const start = buckets.get(first);
  if (!start) return null;
  const window: Sample[] = [];
  let missing = 0;
  let previous = average(start);
  for (let minute = first; minute <= last; minute++) {
    const bucket = buckets.get(minute);
    if (bucket) previous = average(bucket);
    else missing++;
    window.push(previous);
  }
  return missing > MAX_MISSING_MINUTES ? null : window;
}

export class RiskMonitor {
  private readonly scorer: RiskScorer;
  private readonly buckets = new Map<string, Map<number, Bucket>>();
  private readonly latest = new Map<string, number>();
  private readonly visitors = new Map<string, number>();
  private readonly risks = new Map<string, Risk>();

  constructor(scorer: RiskScorer) {
    this.scorer = scorer;
  }

  get threshold(): number {
    return this.scorer.threshold;
  }

  observeRoom(roomId: string, visitors: number): void {
    this.visitors.set(roomId, visitors);
  }

  risk(deviceId: string): Risk | undefined {
    return this.risks.get(deviceId);
  }

  async observeArtwork(
    deviceId: string,
    roomId: string,
    reading: ArtworkReading,
  ): Promise<Risk | null> {
    const minute = Math.floor(reading.ts / MINUTE_MS);
    const buckets = this.buckets.get(deviceId) ?? new Map<number, Bucket>();
    this.buckets.set(deviceId, buckets);

    const bucket = buckets.get(minute) ?? {
      temperatureC: 0,
      humidityPct: 0,
      lux: 0,
      visitors: 0,
      count: 0,
    };
    bucket.temperatureC += reading.temperatureC;
    bucket.humidityPct += reading.humidityPct;
    bucket.lux += reading.lux;
    bucket.visitors += this.visitors.get(roomId) ?? 0;
    bucket.count++;
    buckets.set(minute, bucket);

    const previous = this.latest.get(deviceId);
    if (previous !== undefined && minute <= previous) return null;
    this.latest.set(deviceId, minute);
    for (const key of buckets.keys()) {
      if (key < minute - KEEP_MINUTES) buckets.delete(key);
    }
    if (previous === undefined) return null;

    const window = fillWindow(buckets, minute - 1);
    if (!window) return null;
    const [probability = 0] = await this.scorer.score([features(window)]);
    const risk: Risk = {
      deviceId,
      roomId,
      probability,
      minute: minute - 1,
      inBand: inBand(window[window.length - 1] as Sample),
    };
    this.risks.set(deviceId, risk);
    return risk;
  }

  shouldAlert(risk: Risk, active: boolean): boolean {
    if (!risk.inBand) return false;
    const bar = active ? this.scorer.threshold * CLEAR_RATIO : this.scorer.threshold;
    return risk.probability >= bar;
  }
}
