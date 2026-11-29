export interface ClimateState {
  temperatureC: number;
  humidityPct: number;
}

export interface ClimateInputs {
  readonly minutes: number;
  readonly visitors: number;
  readonly hvacFailed: boolean;
  readonly outdoor?: ClimateState;
  readonly cooling?: number;
  readonly drying?: number;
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

function approach(
  value: number,
  setpoint: number,
  outside: number,
  efficiency: number,
  minutes: number,
) {
  const target = outside + (setpoint - outside) * efficiency;
  const rate = LEAK_RATE_PER_MIN + (HVAC_RATE_PER_MIN - LEAK_RATE_PER_MIN) * efficiency;
  return value + (target - value) * (1 - Math.exp(-rate * minutes));
}

export function stepClimate(state: ClimateState, inputs: ClimateInputs): ClimateState {
  const outdoor = inputs.outdoor ?? OUTDOOR;
  const cooling = inputs.hvacFailed ? 0 : (inputs.cooling ?? 1);
  const drying = inputs.hvacFailed ? 0 : (inputs.drying ?? 1);
  return {
    temperatureC:
      approach(
        state.temperatureC,
        SETPOINT.temperatureC,
        outdoor.temperatureC,
        cooling,
        inputs.minutes,
      ) +
      HEAT_PER_VISITOR_MIN * inputs.visitors * inputs.minutes,
    humidityPct: Math.min(
      100,
      Math.max(
        0,
        approach(
          state.humidityPct,
          SETPOINT.humidityPct,
          outdoor.humidityPct,
          drying,
          inputs.minutes,
        ) +
          MOISTURE_PER_VISITOR_MIN * inputs.visitors * inputs.minutes,
      ),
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
