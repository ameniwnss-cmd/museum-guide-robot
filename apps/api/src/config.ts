import { z } from "zod";

export const Env = z.object({
  API_PORT: z.coerce.number().int().default(4300),
  DATABASE_URL: z.string().default("postgres://museum:change-me@localhost:5434/museum"),
  MQTT_URL: z.string().default("mqtt://localhost:1884"),
  MQTT_USERNAME: z.string().optional(),
  MQTT_PASSWORD: z.string().optional(),
  LOG_LEVEL: z.string().default("info"),
});

export type Env = z.infer<typeof Env>;
