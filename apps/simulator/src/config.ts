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
  SIM_SKIP_CLOSED: z.stringbool().default(true),
  MQTT_URL: z.string().default("mqtt://localhost:1884"),
  MQTT_USERNAME: z.string().optional(),
  MQTT_PASSWORD: z.string().optional(),
  LOG_LEVEL: z.string().default("info"),
});

export type Env = z.infer<typeof Env>;
