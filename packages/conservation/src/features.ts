import { bandSeverity, PAINTING_LIMITS } from "@museum/api-contract";

export interface Sample {
  temperatureC: number;
  humidityPct: number;
  lux: number;
  visitors: number;
}

export const WINDOW_MINUTES = 30;
export const HORIZON_MINUTES = 120;
export const PROJECTION_MINUTES = 60;
export const MAX_CROSSING_MINUTES = 240;

const { temperature, humidity, light } = PAINTING_LIMITS;

export const FEATURE_NAMES = [
  "temperature",
  "temperature_d5",
  "temperature_d15",
  "temperature_d30",
  "temperature_slope",
  "temperature_std",
  "temperature_projected",
  "humidity",
  "humidity_d5",
  "humidity_d15",
  "humidity_d30",
  "humidity_slope",
  "humidity_std",
  "humidity_projected",
  "lux",
  "lux_d5",
  "lux_d15",
  "lux_d30",
  "lux_slope",
  "lux_projected",
  "temperature_headroom_high",
  "temperature_headroom_low",
  "humidity_headroom_high",
  "humidity_headroom_low",
  "lux_headroom",
  "tightest_headroom",
  "projected_headroom",
  "minutes_to_crossing",
  "visitors",
  "visitors_d30",
  "visitors_mean",
] as const;

export function slope(values: readonly number[]): number {
  const n = values.length;
  if (n < 2) return 0;
  const meanX = (n - 1) / 2;
  const meanY = values.reduce((a, b) => a + b, 0) / n;
  let numerator = 0;
  let denominator = 0;
  values.forEach((y, x) => {
    numerator += (x - meanX) * (y - meanY);
    denominator += (x - meanX) ** 2;
  });
  return numerator / denominator;
}

export function standardDeviation(values: readonly number[]): number {
  const mean = values.reduce((a, b) => a + b, 0) / values.length;
  return Math.sqrt(values.reduce((sum, v) => sum + (v - mean) ** 2, 0) / values.length);
}

export function inBand(sample: Sample): boolean {
  return (
    bandSeverity(sample.temperatureC, temperature) === null &&
    bandSeverity(sample.humidityPct, humidity) === null &&
    bandSeverity(sample.lux, light) === null
  );
}

export function features(window: readonly Sample[]): number[] {
  if (window.length !== WINDOW_MINUTES + 1) {
    throw new Error(`expected ${WINDOW_MINUTES + 1} samples, got ${window.length}`);
  }
  const now = window[WINDOW_MINUTES] as Sample;
  const ago = (minutes: number) => window[WINDOW_MINUTES - minutes] as Sample;
  const series = (pick: (s: Sample) => number) => window.map(pick);

  const describe = (pick: (s: Sample) => number, withSpread: boolean) => {
    const values = series(pick);
    const trend = slope(values);
    return [
      pick(now),
      pick(now) - pick(ago(5)),
      pick(now) - pick(ago(15)),
      pick(now) - pick(ago(30)),
      trend,
      ...(withSpread ? [standardDeviation(values)] : []),
      pick(now) + trend * PROJECTION_MINUTES,
    ];
  };

  const headroom = [
    temperature.high - now.temperatureC,
    now.temperatureC - temperature.low,
    humidity.high - now.humidityPct,
    now.humidityPct - humidity.low,
    light.high - now.lux,
  ];
  const spans = [
    temperature.high - temperature.low,
    temperature.high - temperature.low,
    humidity.high - humidity.low,
    humidity.high - humidity.low,
    light.high - light.low,
  ];
  const visitors = series((s) => s.visitors);
  const temperatureSlope = slope(series((s) => s.temperatureC));
  const humiditySlope = slope(series((s) => s.humidityPct));
  const luxSlope = slope(series((s) => s.lux));
  const closing = [temperatureSlope, -temperatureSlope, humiditySlope, -humiditySlope, luxSlope];
  const tightest = (room: readonly number[]) =>
    Math.min(...room.map((h, i) => h / (spans[i] as number)));

  return [
    ...describe((s) => s.temperatureC, true),
    ...describe((s) => s.humidityPct, true),
    ...describe((s) => s.lux, false),
    ...headroom,
    tightest(headroom),
    tightest(headroom.map((h, i) => h - (closing[i] as number) * HORIZON_MINUTES)),
    Math.min(
      MAX_CROSSING_MINUTES,
      ...headroom.map((h, i) => {
        const rate = closing[i] as number;
        return rate > 0 ? Math.max(0, h) / rate : MAX_CROSSING_MINUTES;
      }),
    ),
    now.visitors,
    now.visitors - ago(30).visitors,
    visitors.reduce((a, b) => a + b, 0) / visitors.length,
  ];
}

export function trendAlarm(window: readonly Sample[]): boolean {
  const now = window[window.length - 1] as Sample;
  const ahead = (pick: (s: Sample) => number) =>
    pick(now) + slope(window.map(pick)) * HORIZON_MINUTES;
  return !inBand({
    temperatureC: ahead((s) => s.temperatureC),
    humidityPct: ahead((s) => s.humidityPct),
    lux: ahead((s) => s.lux),
    visitors: now.visitors,
  });
}

export function minutesToExcursion(series: readonly Sample[]): number[] {
  const result = new Array<number>(series.length).fill(Number.POSITIVE_INFINITY);
  let next = Number.POSITIVE_INFINITY;
  for (let i = series.length - 1; i >= 0; i--) {
    result[i] = next - i;
    if (!inBand(series[i] as Sample)) next = i;
  }
  return result;
}
