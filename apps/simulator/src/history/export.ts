import { createWriteStream } from "node:fs";
import { mkdir } from "node:fs/promises";
import { dirname } from "node:path";
import { parseArgs } from "node:util";
import {
  FEATURE_NAMES,
  features,
  HORIZON_MINUTES,
  inBand,
  minutesToExcursion,
  type Sample,
  trendAlarm,
  WINDOW_MINUTES,
} from "@museum/conservation";
import { museum } from "@museum/venue";
import { seeded } from "../world/random.ts";
import { generateHistory, type Incident, MINUTES_PER_DAY } from "./generator.ts";

const { values } = parseArgs({
  options: {
    days: { type: "string", default: "360" },
    seed: { type: "string", default: "2026" },
    out: { type: "string", default: "ml/data/conservation.csv" },
  },
});

const days = Number(values.days);
const trainDays = Math.round(days * (2 / 3));
const validationDays = Math.round(days * (5 / 6));
const TRAIN_STRIDE = 5;

export function splitOf(day: number): "train" | "validation" | "test" {
  if (day < trainDays) return "train";
  if (day < validationDays) return "validation";
  return "test";
}

export function incidentAt(incidents: readonly Incident[], minute: number): string {
  const kinds = incidents.filter((i) => minute >= i.start && minute < i.end).map((i) => i.kind);
  return kinds.length === 0 ? "none" : [...new Set(kinds)].sort().join("+");
}

const rooms = museum.rooms.filter((room) => room.public);
const history = generateHistory(rooms, days, seeded(Number(values.seed)));

await mkdir(dirname(values.out), { recursive: true });
const out = createWriteStream(values.out);
const write = (line: string) =>
  out.write(`${line}\n`) ? Promise.resolve() : new Promise((r) => out.once("drain", r));

await write(
  [
    "split",
    "room",
    "day",
    "minute",
    "in_band",
    "label",
    "trend_alarm",
    "minutes_to_excursion",
    "incident",
    ...FEATURE_NAMES,
  ].join(","),
);

const counts = { train: 0, validation: 0, test: 0, positive: 0, excursions: 0 };
for (const room of history.rooms) {
  const ahead = minutesToExcursion(room.samples);
  for (let i = WINDOW_MINUTES; i < room.samples.length; i++) {
    const day = Math.floor(i / MINUTES_PER_DAY);
    const split = splitOf(day);
    const sample = room.samples[i] as Sample;
    const ok = inBand(sample);
    if (!ok && inBand(room.samples[i - 1] as Sample)) counts.excursions++;
    if (split === "train" && (i % TRAIN_STRIDE !== 0 || !ok)) continue;

    const window = room.samples.slice(i - WINDOW_MINUTES, i + 1);
    const toExcursion = ahead[i] as number;
    const label = ok && toExcursion <= HORIZON_MINUTES;
    counts[split]++;
    if (label) counts.positive++;
    await write(
      [
        split,
        room.roomId,
        day,
        i % MINUTES_PER_DAY,
        ok ? 1 : 0,
        label ? 1 : 0,
        ok && trendAlarm(window) ? 1 : 0,
        Number.isFinite(toExcursion) ? toExcursion : -1,
        incidentAt(room.incidents, i),
        ...features(window).map((v) => Number(v.toFixed(5))),
      ].join(","),
    );
  }
}
out.end();

const incidents = history.rooms.flatMap((r) => r.incidents);
const kinds = [...new Set(incidents.map((i) => i.kind))].map(
  (kind) => `${kind}: ${incidents.filter((i) => i.kind === kind).length}`,
);
process.stdout.write(
  `${days} days x ${rooms.length} galleries -> ${values.out}\n` +
    `rows: train ${counts.train}, validation ${counts.validation}, test ${counts.test}; positive ${counts.positive}\n` +
    `excursions: ${counts.excursions}; incidents: ${kinds.join(", ")}\n`,
);
