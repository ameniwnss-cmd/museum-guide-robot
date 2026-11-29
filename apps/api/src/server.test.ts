import { museum } from "@museum/venue";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { Operations } from "./operations.ts";
import { buildServer } from "./server.ts";
import { MemoryStore } from "./testing/memoryStore.ts";

const NOW = 1_764_000_000_000;

let store: MemoryStore;
let operations: Operations;
let app: Awaited<ReturnType<typeof buildServer>>["app"];

beforeEach(async () => {
  store = new MemoryStore();
  operations = new Operations({
    venue: museum,
    store,
    publish: async () => {},
    broadcast: () => {},
    logger: { info: () => {}, warn: () => {} },
  });
  await operations.start();
  ({ app } = await buildServer({
    venue: museum,
    operations,
    store,
    brokerConnected: () => true,
    artworkImage: async (artworkId) => (artworkId === 28560 ? Buffer.from("jpeg") : null),
    voice: () => ({ say: async (text, voice) => Buffer.from(`${voice}:${text}`) }),
    now: () => NOW,
  }));
});

afterEach(async () => {
  await app.close();
});

describe("API", () => {
  it("reports health", async () => {
    const response = await app.inject("/api/health");
    expect(response.json()).toEqual({
      status: "ok",
      database: true,
      broker: true,
      knowledge: false,
      rejectedMessages: 0,
    });
  });

  it("serves an artwork image, and 404s when there is none", async () => {
    const found = await app.inject("/api/artworks/28560/image");
    expect(found.statusCode).toBe(200);
    expect(found.headers["content-type"]).toBe("image/jpeg");
    expect((await app.inject("/api/artworks/1/image")).statusCode).toBe(404);
  });

  it("speaks a line in the robot's own voice", async () => {
    const spoken = await app.inject({
      method: "POST",
      url: "/api/speech/say",
      payload: { text: "Hello!", robotId: "guide-2" },
    });
    expect(spoken.statusCode).toBe(200);
    expect(spoken.headers["content-type"]).toBe("audio/wav");
    expect(spoken.body).toBe("af_heart:Hello!");
    const other = await app.inject({
      method: "POST",
      url: "/api/speech/say",
      payload: { text: "Hello!", robotId: "guide-1" },
    });
    expect(other.body).toBe("bf_emma:Hello!");
  });

  it("refuses to speak for an unknown robot or an empty line", async () => {
    const say = (payload: object) =>
      app.inject({ method: "POST", url: "/api/speech/say", payload });
    expect((await say({ text: "Hi", robotId: "guide-9" })).statusCode).toBe(404);
    expect((await say({ text: " ", robotId: "guide-2" })).statusCode).toBe(400);
  });

  it("lists every registered device", async () => {
    const devices = (await app.inject("/api/devices")).json() as { id: string }[];
    expect(devices.map((d) => d.id).sort()).toEqual(museum.devices.map((d) => d.id).sort());
  });

  it("accepts a valid command with 202", async () => {
    const response = await app.inject({
      method: "POST",
      url: "/api/devices/guide-1/commands",
      payload: { action: "chime", pattern: "success" },
    });
    expect(response.statusCode).toBe(202);
    expect(response.json()).toMatchObject({ action: "chime", status: "sent", issuedMs: NOW });
  });

  it("rejects an unsupported command with 422 and the reason", async () => {
    const response = await app.inject({
      method: "POST",
      url: "/api/devices/guide-1/commands",
      payload: { action: "set-expression", expression: "angry" },
    });
    expect(response.statusCode).toBe(422);
    expect(response.json().detail).toMatch(/expression/);
  });

  it("answers 404 for unknown devices and alerts, 400 for bad input", async () => {
    expect((await app.inject("/api/devices/nope/history")).statusCode).toBe(404);
    expect((await app.inject("/api/devices/Bad!/history")).statusCode).toBe(400);
    expect((await app.inject("/api/devices/guide-1/history?minutes=0")).statusCode).toBe(400);
    expect(
      (await app.inject({ method: "POST", url: "/api/alerts/7/acknowledge" })).statusCode,
    ).toBe(404);
  });

  it("acknowledges an alert", async () => {
    await operations.handleMessage(
      "museum/robot/guide-1/status",
      JSON.stringify({ online: false }),
      true,
      NOW,
    );
    const [alert] = (await app.inject("/api/alerts")).json() as { id: number }[];
    const response = await app.inject({
      method: "POST",
      url: `/api/alerts/${alert?.id}/acknowledge`,
    });
    expect(response.json()).toMatchObject({ kind: "device-offline", acknowledgedMs: NOW });
  });
});
