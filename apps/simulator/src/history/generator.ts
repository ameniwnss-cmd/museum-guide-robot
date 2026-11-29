import type { Sample } from "@museum/conservation";
import type { Room } from "@museum/venue";
import {
  CLOSED_LUX,
  type ClimateState,
  DAYLIGHT_PEAK_LUX,
  daylight,
  GALLERY_LUX,
  SETPOINT,
  SUNLIGHT_LUX,
  stepClimate,
} from "../world/climate.ts";
import { between, gaussian, integer, pick, type Random } from "../world/random.ts";
import { arrivalsPerMinute, isOpen, WINDOW_FACTORS } from "../world/world.ts";

export const MINUTES_PER_DAY = 1440;

export type IncidentKind =
  | "hvac-failure"
  | "hvac-degraded"
  | "dehumidifier-failure"
  | "tour-group"
  | "sun-patch"
  | "direct-sunlight";

export interface Incident {
  kind: IncidentKind;
  start: number;
  end: number;
  strength: number;
}

export interface Weather {
  season: "winter" | "mild" | "summer";
  meanTemperatureC: number;
  humidityPct: number;
  sunny: boolean;
  busyness: number;
}

export interface RoomHistory {
  roomId: string;
  samples: Sample[];
  incidents: Incident[];
}

const INCIDENT_ODDS: Readonly<Record<IncidentKind, number>> = {
  "hvac-failure": 0.07,
  "hvac-degraded": 0.1,
  "dehumidifier-failure": 0.07,
  "tour-group": 0.3,
  "sun-patch": 0.35,
  "direct-sunlight": 0.04,
};

const SUN_RAMP_MINUTES = 30;
const PEAK_ARRIVALS = arrivalsPerMinute(14 * 60);
const SENSOR_NOISE = { temperatureC: 0.05, humidityPct: 0.3, lux: 3 } as const;

export function dayWeather(random: Random): Weather {
  const season = pick(random, ["winter", "mild", "mild", "summer"] as const);
  const [low, high, dryLow, dryHigh] =
    season === "winter"
      ? [-2, 9, 20, 45]
      : season === "summer"
        ? [24, 35, 50, 85]
        : [10, 22, 40, 70];
  return {
    season,
    meanTemperatureC: between(random, low, high),
    humidityPct: between(random, dryLow, dryHigh),
    sunny: random() < 0.5,
    busyness: between(random, 0.5, 1.5),
  };
}

export function outdoorAt(weather: Weather, clockMinutes: number): ClimateState {
  const swing = 4 * Math.sin((2 * Math.PI * (clockMinutes - 9 * 60)) / MINUTES_PER_DAY);
  return {
    temperatureC: weather.meanTemperatureC + swing,
    humidityPct: Math.min(100, Math.max(5, weather.humidityPct - swing * 2)),
  };
}

function incidentsFor(random: Random, room: Room, weather: Weather, dayStart: number): Incident[] {
  const incidents: Incident[] = [];
  const window = WINDOW_FACTORS[room.id] ?? 0;
  const add = (kind: IncidentKind, start: number, minutes: number, strength: number) =>
    incidents.push({
      kind,
      start: dayStart + start,
      end: dayStart + start + minutes,
      strength,
    });

  if (random() < INCIDENT_ODDS["hvac-failure"]) {
    add("hvac-failure", integer(random, 0, 1380), integer(random, 60, 480), 0);
  }
  if (random() < INCIDENT_ODDS["hvac-degraded"]) {
    add(
      "hvac-degraded",
      integer(random, 0, 1200),
      integer(random, 120, 600),
      between(random, 0.15, 0.6),
    );
  }
  if (random() < INCIDENT_ODDS["dehumidifier-failure"]) {
    add(
      "dehumidifier-failure",
      integer(random, 0, 1200),
      integer(random, 120, 480),
      between(random, 0, 0.3),
    );
  }
  if (random() < INCIDENT_ODDS["tour-group"]) {
    add(
      "tour-group",
      integer(random, 10 * 60, 16 * 60),
      integer(random, 30, 60),
      integer(random, 20, 40),
    );
  }
  if (window > 0 && weather.sunny && random() < INCIDENT_ODDS["sun-patch"]) {
    add(
      "sun-patch",
      integer(random, 11 * 60, 15 * 60),
      integer(random, 60, 150),
      between(random, 180, 450),
    );
  }
  if (window > 0 && random() < INCIDENT_ODDS["direct-sunlight"]) {
    add(
      "direct-sunlight",
      integer(random, 11 * 60, 16 * 60),
      integer(random, 20, 90),
      SUNLIGHT_LUX,
    );
  }
  return incidents;
}

const active = (incidents: readonly Incident[], kind: IncidentKind, minute: number) =>
  incidents.find((i) => i.kind === kind && minute >= i.start && minute < i.end);

function sunPatchLux(incident: Incident | undefined, minute: number): number {
  if (!incident) return 0;
  const rampIn = Math.min(1, (minute - incident.start) / SUN_RAMP_MINUTES);
  const rampOut = Math.min(1, (incident.end - minute) / SUN_RAMP_MINUTES);
  return incident.strength * Math.max(0, Math.min(rampIn, rampOut));
}

export function generateHistory(
  rooms: readonly Room[],
  days: number,
  random: Random,
): { weather: Weather[]; rooms: RoomHistory[] } {
  const weather = Array.from({ length: days }, () => dayWeather(random));
  const histories = rooms.map((room) => {
    const window = WINDOW_FACTORS[room.id] ?? 0;
    const popularity = between(random, 0.25, 0.45);
    const incidents = weather.flatMap((w, day) =>
      incidentsFor(random, room, w, day * MINUTES_PER_DAY),
    );
    let climate: ClimateState = { ...SETPOINT };
    let visitors = 0;
    const samples: Sample[] = [];

    for (let minute = 0; minute < days * MINUTES_PER_DAY; minute++) {
      const day = Math.floor(minute / MINUTES_PER_DAY);
      const clock = minute % MINUTES_PER_DAY;
      const today = weather[day] as Weather;
      const open = isOpen(clock);

      const surge = active(incidents, "tour-group", minute)?.strength ?? 0;
      const target = open
        ? room.capacity * popularity * today.busyness * (arrivalsPerMinute(clock) / PEAK_ARRIVALS) +
          surge
        : 0;
      visitors = Math.max(0, visitors + (target - visitors) * 0.15 + gaussian(random, 0.8));
      const people = Math.round(visitors);

      const failed = active(incidents, "hvac-failure", minute) !== undefined;
      const degraded = active(incidents, "hvac-degraded", minute)?.strength ?? 1;
      const drying = active(incidents, "dehumidifier-failure", minute)?.strength ?? 1;
      climate = stepClimate(climate, {
        minutes: 1,
        visitors: people,
        hvacFailed: failed,
        outdoor: outdoorAt(today, clock),
        cooling: degraded,
        drying: Math.min(degraded, drying),
      });

      const daylightLux = DAYLIGHT_PEAK_LUX * window * daylight(clock) * (today.sunny ? 1 : 0.35);
      const lux = open
        ? GALLERY_LUX +
          daylightLux +
          sunPatchLux(active(incidents, "sun-patch", minute), minute) +
          (active(incidents, "direct-sunlight", minute)?.strength ?? 0)
        : CLOSED_LUX;

      samples.push({
        temperatureC: climate.temperatureC + gaussian(random, SENSOR_NOISE.temperatureC),
        humidityPct: Math.min(
          100,
          Math.max(0, climate.humidityPct + gaussian(random, SENSOR_NOISE.humidityPct)),
        ),
        lux: Math.max(0, lux + gaussian(random, SENSOR_NOISE.lux)),
        visitors: people,
      });
    }
    return { roomId: room.id, samples, incidents };
  });
  return { weather, rooms: histories };
}
