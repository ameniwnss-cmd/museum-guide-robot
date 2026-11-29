import { museum } from "@museum/venue";
import type { ArtworkRecognizer } from "@museum/vision";
import { describe, expect, it } from "vitest";
import { Operations } from "./operations.ts";
import { buildServer } from "./server.ts";
import { MemoryStore } from "./testing/memoryStore.ts";

const BEDROOM = 28560;

async function server(recognizer: ArtworkRecognizer | null) {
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
      recognizer: () => recognizer,
      now: () => 0,
    })
  ).app;
}

const upload = (payload: Buffer, type = "image/jpeg") => ({
  method: "POST" as const,
  url: "/api/vision/recognize",
  headers: { "content-type": type },
  payload,
});

describe("POST /api/vision/recognize", () => {
  it("names the recognised work with its gallery", async () => {
    const app = await server({
      model: "test",
      recognize: async () => ({
        match: { artworkId: BEDROOM, similarity: 0.71 },
        candidates: [{ artworkId: BEDROOM, similarity: 0.71 }],
      }),
    });
    const response = await app.inject(upload(Buffer.from([1, 2, 3])));
    expect(response.json()).toMatchObject({
      match: { artworkId: BEDROOM, title: "The Bedroom", exhibitId: "the-bedroom" },
    });
    await app.close();
  });

  it("returns no match but keeps candidates when unsure", async () => {
    const app = await server({
      model: "test",
      recognize: async () => ({
        match: null,
        candidates: [{ artworkId: BEDROOM, similarity: 0.2 }],
      }),
    });
    const body = (await app.inject(upload(Buffer.from([1])))).json();
    expect(body.match).toBeNull();
    expect(body.candidates).toHaveLength(1);
    await app.close();
  });

  it("answers 503 while loading and 400 for an empty upload", async () => {
    const loading = await server(null);
    expect((await loading.inject(upload(Buffer.from([1])))).statusCode).toBe(503);
    await loading.close();
    const ready = await server({
      model: "test",
      recognize: async () => ({ match: null, candidates: [] }),
    });
    expect((await ready.inject(upload(Buffer.alloc(0)))).statusCode).toBe(400);
    await ready.close();
  });
});
