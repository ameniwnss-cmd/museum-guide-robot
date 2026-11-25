export interface ClimateState {
  temperatureC: number;
  humidityPct: number;
}

export interface ClimateInputs {
  readonly minutes: number;
  readonly visitors: number;
  readonly hvacFailed: boolean;
}

export const SETPOINT = { temperatureC: 21, humidityPct: 50 } as const;
export const OUTDOOR = { temperatureC: 27, humidityPct: 68 } as const;
export const HVAC_RATE_PER_MIN = 0.2;
export const LEAK_RATE_PER_MIN = 0.05;
export const HEAT_PER_VISITOR_MIN = 0.003;
export const MOISTURE_PER_VISITOR_MIN = 0.012;

export const GALLERY_LUX = 150;
export const CLOSED_LUX = 5;
export const DAYLIGHT_PEAK_LUX = 400;
export const SUNLIGHT_LUX = 480;

export function stepClimate(state: ClimateState, inputs: ClimateInputs): ClimateState {
  const target = inputs.hvacFailed ? OUTDOOR : SETPOINT;
  const rate = inputs.hvacFailed ? LEAK_RATE_PER_MIN : HVAC_RATE_PER_MIN;
  const pull = 1 - Math.exp(-rate * inputs.minutes);
  return {
    temperatureC:
      state.temperatureC +
      (target.temperatureC - state.temperatureC) * pull +
      HEAT_PER_VISITOR_MIN * inputs.visitors * inputs.minutes,
    humidityPct: Math.min(
      100,
      state.humidityPct +
        (target.humidityPct - state.humidityPct) * pull +
        MOISTURE_PER_VISITOR_MIN * inputs.visitors * inputs.minutes,
    ),
  };
}

export function daylight(clockMinutes: number): number {
  const hours = clockMinutes / 60;
  return Math.max(0, Math.sin((Math.PI * (hours - 6)) / 12));
}

export function lightLevel(
  clockMinutes: number,
  open: boolean,
  windowFactor: number,
  sunlight: boolean,
): number {
  if (!open) return CLOSED_LUX;
  return (
    GALLERY_LUX +
    DAYLIGHT_PEAK_LUX * windowFactor * daylight(clockMinutes) +
    (sunlight ? SUNLIGHT_LUX : 0)
  );
}
