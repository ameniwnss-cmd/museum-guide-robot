import type { KnowledgeAnswer } from "@museum/api-contract";
import { type Artwork, artworkById, collection } from "@museum/collection";
import {
  CONFIDENT_SCORE,
  chunkCollection,
  Embedder,
  KnowledgeBase,
  type Passage,
  Reranker,
  type SearchOptions,
} from "@museum/knowledge";
import { museum, type Venue } from "@museum/venue";
import type { Sql } from "../db/database.ts";

export interface KnowledgeSearch {
  search(query: string, options?: SearchOptions): Promise<Passage[]>;
}

const exhibits = new Map(museum.exhibits.map((exhibit) => [exhibit.artworkId, exhibit.id]));

export function placeText(venue: Venue, artwork: Artwork): string {
  const exhibit = venue.exhibits.find((e) => e.artworkId === artwork.id);
  return exhibit ? `On view in this room, ${venue.name}` : "Not on view in this room";
}

export function toAnswer(query: string, passages: readonly Passage[]): KnowledgeAnswer {
  const hits = passages.flatMap((passage) => {
    const artwork = artworkById(passage.artworkId);
    if (!artwork) return [];
    return [
      {
        artworkId: artwork.id,
        title: artwork.title,
        artist: artwork.artist,
        exhibitId: exhibits.get(artwork.id) ?? null,
        aicGallery: artwork.aicGallery,
        kind: passage.kind,
        excerpt: passage.content,
        score: passage.score,
      },
    ];
  });
  const best = hits[0]?.score;
  return { query, confident: best !== undefined && best >= CONFIDENT_SCORE, hits };
}

export interface LoadReport {
  chunks: number;
  embedded: number;
  removed: number;
  ms: number;
}

export async function loadKnowledge(
  sql: Sql,
  venue: Venue,
): Promise<{ knowledge: KnowledgeBase; report: LoadReport }> {
  const started = Date.now();
  const [embedder, reranker] = await Promise.all([Embedder.load(), Reranker.load()]);
  const knowledge = new KnowledgeBase(sql, embedder, reranker);
  const sync = await knowledge.sync(
    chunkCollection(collection.artworks, (artwork) => placeText(venue, artwork)),
  );
  return {
    knowledge,
    report: {
      chunks: sync.total,
      embedded: sync.embedded,
      removed: sync.removed,
      ms: Date.now() - started,
    },
  };
}

export const CACHED_SEARCHES = 200;

export function cached(search: KnowledgeSearch, size = CACHED_SEARCHES): KnowledgeSearch {
  const results = new Map<string, Promise<Passage[]>>();
  return {
    search(query, options = {}) {
      const key = JSON.stringify([query.trim().toLowerCase(), options]);
      const hit = results.get(key);
      if (hit) {
        results.delete(key);
        results.set(key, hit);
        return hit;
      }
      const pending = search.search(query, options);
      results.set(key, pending);
      pending.catch(() => results.delete(key));
      if (results.size > size) {
        const oldest = results.keys().next();
        if (!oldest.done) results.delete(oldest.value);
      }
      return pending;
    },
  };
}
