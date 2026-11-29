import { museum } from "@museum/venue";
import { describe, expect, it } from "vitest";
import { Operations } from "../operations.ts";
import { buildServer } from "../server.ts";
import { MemoryStore } from "../testing/memoryStore.ts";
import {
  cachedVoice,
  extensionFor,
  galleryVocabulary,
  type Transcriber,
  WhisperTranscriber,
} from "./speech.ts";

describe("WhisperTranscriber", () => {
  it("uploads the audio as a named file and returns the trimmed text", async () => {
    let sent: FormData | undefined;
    const whisper = new WhisperTranscriber({
      baseUrl: "https://llm.test/v1",
      apiKey: "key",
      model: "whisper-test",
      fetch: async (_url, init) => {
        sent = init?.body as FormData;
        return new Response(JSON.stringify({ text: "  Where is the Bedroom? " }));
      },
    });
    const text = await whisper.transcribe(new Uint8Array([1, 2, 3]), "audio/webm;codecs=opus");
    expect(text).toBe("Where is the Bedroom?");
    expect(sent?.get("model")).toBe("whisper-test");
    expect((sent?.get("file") as File | undefined)?.name).toBe("speech.webm");
  });

  it("maps container types to file extensions", () => {
    expect(extensionFor("audio/ogg; codecs=opus")).toBe("ogg");
    expect(extensionFor("audio/x-unknown")).toBe("webm");
  });
});

describe("POST /api/speech/transcribe", () => {
  async function server(transcriber: Transcriber | null) {
    const store = new MemoryStore();
    const operations = new Operations({
      venue: museum,
      store,
      publish: async () => {},
      broadcast: () => {},
      logger: { info: () => {}, warn: () => {} },
    });
    return (
      await buildServer({
        venue: museum,
        operations,
        store,
        brokerConnected: () => true,
        transcriber,
        now: () => 0,
      })
    ).app;
  }

  it("transcribes an audio body", async () => {
    const app = await server({ transcribe: async (audio) => `${audio.length} bytes` });
    const response = await app.inject({
      method: "POST",
      url: "/api/speech/transcribe",
      headers: { "content-type": "audio/webm" },
      payload: Buffer.from([1, 2, 3, 4]),
    });
    expect(response.json()).toEqual({ text: "4 bytes" });
    await app.close();
  });

  it("answers 503 without a speech model and 400 for an empty body", async () => {
    const off = await server(null);
    const unavailable = await off.inject({
      method: "POST",
      url: "/api/speech/transcribe",
      headers: { "content-type": "audio/webm" },
      payload: Buffer.from([1]),
    });
    expect(unavailable.statusCode).toBe(503);
    await off.close();

    const on = await server({ transcribe: async () => "x" });
    const empty = await on.inject({
      method: "POST",
      url: "/api/speech/transcribe",
      headers: { "content-type": "audio/webm" },
      payload: Buffer.alloc(0),
    });
    expect(empty.statusCode).toBe(400);
    await on.close();
  });
});

describe("cachedVoice", () => {
  it("synthesises a repeated line once per voice", async () => {
    const made: string[] = [];
    const voice = cachedVoice({
      say: async (text, name) => {
        made.push(`${name}:${text}`);
        return Buffer.from(text);
      },
    });
    await voice.say("Hello!", "af_heart");
    await voice.say("Hello!", "af_heart");
    await voice.say("Hello!", "bf_emma");
    expect(made).toEqual(["af_heart:Hello!", "bf_emma:Hello!"]);
  });
});

describe("gallery vocabulary", () => {
  it("tells speech recognition the artists and titles in the room", async () => {
    const vocabulary = galleryVocabulary(museum);
    expect(vocabulary).toContain("Water Lilies by Claude Monet");
    expect(vocabulary).toContain("The Bedroom by Vincent van Gogh");

    let sent: FormData | undefined;
    const whisper = new WhisperTranscriber({
      baseUrl: "https://llm.test/v1",
      apiKey: "key",
      model: "whisper-test",
      vocabulary,
      fetch: async (_url, init) => {
        sent = init?.body as FormData;
        return new Response(JSON.stringify({ text: "Claude Monet" }));
      },
    });
    await whisper.transcribe(new Uint8Array([1]), "audio/wav");
    expect(sent?.get("prompt")).toBe(vocabulary);
  });
});
