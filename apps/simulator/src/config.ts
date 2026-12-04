import { z } from "zod";

const clockTime = z
  .string()
  .regex(/^([01]\d|2[0-3]):[0-5]\d$/)
  .transform((value) => {
    const [hours = 0, minutes = 0] = value.split(":").map(Number);
    return hours * 60 + minutes;
  });

export const Env = z.object({
  SIM_PORT: z.coerce.number().int().default(4400),
  SIM_SPEED: z.coerce.number().positive().max(120).default(1),
  SIM_START: clockTime.prefault("12:00"),
  SIM_SEED: z.coerce.number().int().default(7),
  SIM_ROBOT_SPEED: z.coerce.number().positive().max(10).default(1),
  SIM_SKIP_CLOSED: z.stringbool().default(true),
  SIM_TWIN_WOKWI: z.stringbool().default(false),
  SIM_SWAPPABLE: z.string().default("guide-2"),
  SIM_WOKWI_SPEEDUP: z.coerce.number().min(1).max(10).default(7),
  MQTT_URL: z.string().default("mqtt://localhost:1884"),
  MQTT_USERNAME: z.string().optional(),
  MQTT_PASSWORD: z.string().optional(),
  LOG_LEVEL: z.string().default("info"),
  AUTH_SECRET: z.string().optional(),
});

export type Env = z.infer<typeof Env>;
