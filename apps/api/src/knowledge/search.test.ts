import type { Passage } from "@museum/knowledge";
import { museum } from "@museum/venue";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { Operations } from "../operations.ts";
import { buildServer } from "../server.ts";
import { MemoryStore } from "../testing/memoryStore.ts";
import { cached, type KnowledgeSearch, toAnswer } from "./search.ts";

const BEDROOM = 28560;

const passage = (artworkId: number, score: number): Passage => ({
  id: `${artworkId}:facts:0`,
  artworkId,
  kind: "facts",
  content: "excerpt",
  score,
});

describe("toAnswer", () => {
  it("is confident when the best passage clears the threshold", () => {
    const answer = toAnswer("bedroom", [passage(BEDROOM, 8.8)]);
    expect(answer.confident).toBe(true);
    expect(answer.hits[0]).toMatchObject({ title: "The Bedroom", exhibitId: "the-bedroom" });
  });

  it("is not confident when every passage scores low or nothing is found", () => {
    expect(toAnswer("mona lisa", [passage(BEDROOM, -10.7)]).confident).toBe(false);
    expect(toAnswer("nothing", []).confident).toBe(false);
  });

  it("drops passages for artworks that are no longer in the collection", () => {
    expect(toAnswer("q", [passage(1, 5)]).hits).toEqual([]);
  });
});

describe("GET /api/knowledge/search", () => {
  let searcher: KnowledgeSearch | null;
  let app: Awaited<ReturnType<typeof buildServer>>["app"];

  beforeEach(async () => {
    searcher = null;
    const store = new MemoryStore();
    const operations = new Operations({
      venue: museum,
      store,
      publish: async () => {},
      broadcast: () => {},
      logger: { info: () => {}, warn: () => {} },
    });
    ({ app } = await buildServer({
      venue: museum,
      operations,
      store,
      brokerConnected: () => true,
      knowledge: () => searcher,
      now: () => 0,
    }));
  });

  afterEach(async () => {
    await app.close();
  });

  it("answers 503 while the models are loading", async () => {
    const response = await app.inject({ url: "/api/knowledge/search?q=bedroom" });
    expect(response.statusCode).toBe(503);
    expect((await app.inject({ url: "/api/health" })).json().knowledge).toBe(false);
  });

  it("returns ranked hits once ready", async () => {
    searcher = { search: async () => [passage(BEDROOM, 8.8)] };
    const response = await app.inject({ url: "/api/knowledge/search?q=bedroom" });
    expect(response.statusCode).toBe(200);
    expect(response.json()).toMatchObject({ confident: true, hits: [{ artworkId: BEDROOM }] });
  });

  it("rejects an empty query", async () => {
    searcher = { search: async () => [] };
    expect((await app.inject({ url: "/api/knowledge/search?q=%20" })).statusCode).toBe(400);
  });
});

describe("cached", () => {
  it("answers a repeated question without searching again, ignoring case and spaces", async () => {
    let calls = 0;
    const search = cached({
      search: async () => {
        calls++;
        return [passage(BEDROOM, 1)];
      },
    });
    await search.search("Van Gogh's bedroom", { limit: 8 });
    await search.search("  van gogh's BEDROOM ", { limit: 8 });
    await search.search("Van Gogh's bedroom", { limit: 3 });
    expect(calls).toBe(2);
  });

  it("forgets a failed search so it can be tried again", async () => {
    let calls = 0;
    const search = cached({
      search: async () => {
        calls++;
        if (calls === 1) throw new Error("busy");
        return [];
      },
    });
    await expect(search.search("q")).rejects.toThrow("busy");
    await search.search("q");
    expect(calls).toBe(2);
  });

  it("keeps only the most recent questions", async () => {
    let calls = 0;
    const search = cached(
      {
        search: async () => {
          calls++;
          return [];
        },
      },
      2,
    );
    for (const q of ["a", "b", "c", "a"]) await search.search(q);
    expect(calls).toBe(4);
  });
});
