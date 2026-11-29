import { z } from "zod";

export interface ToolCall {
  id: string;
  type: "function";
  function: { name: string; arguments: string };
}

export type ChatMessage =
  | { role: "system" | "user"; content: string }
  | { role: "assistant"; content: string | null; tool_calls?: ToolCall[] }
  | { role: "tool"; tool_call_id: string; content: string };

export interface ToolSpec {
  type: "function";
  function: { name: string; description: string; parameters: unknown };
}

export interface Completion {
  model: string;
  content: string | null;
  reasoning: string | null;
  toolCalls: ToolCall[];
  promptTokens: number;
  completionTokens: number;
  ms: number;
}

export type Effort = "understand" | "speak";

export interface ChatModel {
  complete(
    messages: readonly ChatMessage[],
    tools: readonly ToolSpec[],
    effort?: Effort,
  ): Promise<Completion>;
}

export class RateLimitedError extends Error {}

export class InvalidToolCallError extends Error {}

const INVALID_TOOL_CALL = /tool call validation failed|tool_use_failed|tool choice is none/i;

const Response = z.object({
  model: z.string(),
  choices: z
    .array(
      z.object({
        message: z.object({
          content: z.string().nullish(),
          reasoning: z.string().nullish(),
          tool_calls: z
            .array(
              z.object({
                id: z.string(),
                type: z.literal("function"),
                function: z.object({ name: z.string(), arguments: z.string() }),
              }),
            )
            .nullish(),
        }),
      }),
    )
    .min(1),
  usage: z.object({ prompt_tokens: z.int(), completion_tokens: z.int() }).nullish(),
});

export interface ChatClientOptions {
  baseUrl: string;
  apiKey: string;
  models: readonly string[];
  maxWaitMs?: number;
  fetch?: typeof fetch;
  sleep?: (ms: number) => Promise<void>;
}

const DEFAULT_MAX_WAIT_MS = 20_000;

const reasoningFor = (model: string) => (model.startsWith("qwen/") ? "none" : "low");

const withoutThinking = (text: string) => text.replace(/<think>[\s\S]*?<\/think>/g, "").trim();

export function retryDelayMs(headers: Headers): number | null {
  const header = headers.get("retry-after");
  if (header === null) return null;
  const seconds = Number(header);
  return Number.isFinite(seconds) ? Math.max(0, seconds * 1000) : null;
}

export class ChatClient implements ChatModel {
  private readonly options: Required<ChatClientOptions>;
  private readonly restingUntil = new Map<string, number>();

  constructor(options: ChatClientOptions) {
    if (options.models.length === 0) throw new Error("at least one model is required");
    this.options = {
      maxWaitMs: DEFAULT_MAX_WAIT_MS,
      fetch: globalThis.fetch,
      sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
      ...options,
    };
  }

  private async call(model: string, messages: readonly ChatMessage[], tools: readonly ToolSpec[]) {
    const started = performance.now();
    const response = await this.options.fetch(`${this.options.baseUrl}/chat/completions`, {
      method: "POST",
      headers: {
        authorization: `Bearer ${this.options.apiKey}`,
        "content-type": "application/json",
      },
      body: JSON.stringify({
        model,
        messages,
        ...(tools.length > 0 ? { tools, tool_choice: "auto" } : {}),
        reasoning_effort: reasoningFor(model),
        temperature: 0.3,
      }),
    });
    return { response, ms: performance.now() - started };
  }

  private order(effort: Effort): readonly string[] {
    const [best, ...others] = this.options.models;
    const preferred = effort === "speak" && best ? [...others, best] : this.options.models;
    const now = Date.now();
    const rested = preferred.filter((model) => (this.restingUntil.get(model) ?? 0) <= now);
    return rested.length > 0 ? rested : preferred;
  }

  async complete(
    messages: readonly ChatMessage[],
    tools: readonly ToolSpec[],
    effort: Effort = "understand",
  ): Promise<Completion> {
    let shortestWait: number | null = null;
    for (let attempt = 0; attempt < 2; attempt++) {
      for (const model of this.order(effort)) {
        const { response, ms } = await this.call(model, messages, tools);
        if (response.status === 429) {
          const wait = retryDelayMs(response.headers) ?? this.options.maxWaitMs;
          if (wait > this.options.maxWaitMs) this.restingUntil.set(model, Date.now() + wait);
          shortestWait = shortestWait === null ? wait : Math.min(shortestWait, wait);
          continue;
        }
        if (!response.ok) {
          const detail = await response.text();
          const message = `model ${model} failed with ${response.status}: ${detail}`;
          if (response.status === 400 && INVALID_TOOL_CALL.test(detail)) {
            throw new InvalidToolCallError(message);
          }
          throw new Error(message);
        }
        const body = Response.parse(await response.json());
        const message = body.choices[0]?.message;
        return {
          model: body.model,
          content: withoutThinking(message?.content ?? "") || null,
          reasoning: message?.reasoning?.trim() || null,
          toolCalls: message?.tool_calls ?? [],
          promptTokens: body.usage?.prompt_tokens ?? 0,
          completionTokens: body.usage?.completion_tokens ?? 0,
          ms,
        };
      }
      if (attempt === 0 && shortestWait !== null && shortestWait <= this.options.maxWaitMs) {
        await this.options.sleep(shortestWait);
        shortestWait = null;
        continue;
      }
      break;
    }
    throw new RateLimitedError("every model is rate limited");
  }
}
