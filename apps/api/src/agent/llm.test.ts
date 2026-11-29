import { describe, expect, it } from "vitest";
import { ChatClient, InvalidToolCallError, RateLimitedError, retryDelayMs } from "./llm.ts";

const ok = (model: string, content: string) =>
  new Response(
    JSON.stringify({
      model,
      choices: [{ message: { content, reasoning: "thinking" } }],
      usage: { prompt_tokens: 12, completion_tokens: 3 },
    }),
    { status: 200 },
  );

const limited = (retryAfter = "1") =>
  new Response("{}", { status: 429, headers: { "retry-after": retryAfter } });

function client(responses: Response[], models = ["big", "small"]) {
  const requested: string[] = [];
  const waits: number[] = [];
  const chat = new ChatClient({
    baseUrl: "https://llm.test/v1",
    apiKey: "key",
    models,
    fetch: async (_url, init) => {
      requested.push(JSON.parse(String(init?.body)).model);
      const next = responses.shift();
      if (!next) throw new Error("no response scripted");
      return next;
    },
    sleep: async (ms) => {
      waits.push(ms);
    },
  });
  return { chat, requested, waits };
}

describe("ChatClient", () => {
  it("parses content, reasoning and token usage", async () => {
    const { chat } = client([ok("big", " Hello ")]);
    const completion = await chat.complete([{ role: "user", content: "hi" }], []);
    expect(completion).toMatchObject({
      model: "big",
      content: "Hello",
      reasoning: "thinking",
      toolCalls: [],
      promptTokens: 12,
    });
  });

  it("falls back to the next model when one is rate limited", async () => {
    const { chat, requested } = client([limited(), ok("small", "hi")]);
    const completion = await chat.complete([{ role: "user", content: "hi" }], []);
    expect(requested).toEqual(["big", "small"]);
    expect(completion.model).toBe("small");
  });

  it("waits for the shortest retry-after once, then gives up", async () => {
    const { chat, waits } = client([limited("3"), limited("2"), limited(), limited()]);
    await expect(chat.complete([{ role: "user", content: "hi" }], [])).rejects.toBeInstanceOf(
      RateLimitedError,
    );
    expect(waits).toEqual([2000]);
  });

  it("surfaces other errors", async () => {
    const { chat } = client([new Response("bad", { status: 400 })]);
    await expect(chat.complete([{ role: "user", content: "hi" }], [])).rejects.toThrow(/400/);
  });

  it("tells a tool call the provider rejected apart from other errors", async () => {
    const rejected = new Response(
      JSON.stringify({ error: { message: "Tool call validation failed: minutes must be >= 5" } }),
      { status: 400 },
    );
    const { chat } = client([rejected]);
    await expect(chat.complete([{ role: "user", content: "hi" }], [])).rejects.toBeInstanceOf(
      InvalidToolCallError,
    );
  });
});

describe("retryDelayMs", () => {
  it("reads seconds from retry-after", () => {
    expect(retryDelayMs(new Headers({ "retry-after": "2.5" }))).toBe(2500);
    expect(retryDelayMs(new Headers())).toBeNull();
  });
});
