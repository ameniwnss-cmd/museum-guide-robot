import { z } from "zod";

export const Env = z.object({
  API_PORT: z.coerce.number().int().default(4300),
  DATABASE_URL: z.string().default("postgres://museum:change-me@localhost:5434/museum"),
  MQTT_URL: z.string().default("mqtt://localhost:1884"),
  MQTT_USERNAME: z.string().optional(),
  MQTT_PASSWORD: z.string().optional(),
  GROQ_API_KEY: z.string().optional(),
  LLM_BASE_URL: z.string().default("https://api.groq.com/openai/v1"),
  LLM_MODELS: z
    .string()
    .default("openai/gpt-oss-120b,qwen/qwen3.8-27b,openai/gpt-oss-20b")
    .transform((value) =>
      value
        .split(",")
        .map((model) => model.trim())
        .filter(Boolean),
    ),
  STT_MODEL: z.string().default("whisper-large-v3-turbo"),
  LOG_LEVEL: z.string().default("info"),
  STAFF_USER: z.string().default("staff"),
  STAFF_PASSWORD_HASH: z.string().optional(),
  AUTH_SECRET: z.string().optional(),
  TOUR_SILENCE_MS: z.coerce.number().int().min(1000).default(12_000),
  TOUR_SPEECH_SCALE: z.coerce.number().positive().max(1).default(1),
});

export type Env = z.infer<typeof Env>;
