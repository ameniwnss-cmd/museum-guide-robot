import { z } from "zod";

export const GalleryIndex = z.object({
  model: z.string(),
  threshold: z.number(),
  entries: z.array(z.object({ artworkId: z.int().positive(), vector: z.array(z.number()) })),
});
export type GalleryIndex = z.infer<typeof GalleryIndex>;

export interface Match {
  artworkId: number;
  similarity: number;
}

export const dot = (a: readonly number[], b: readonly number[]) =>
  a.reduce((sum, value, i) => sum + value * (b[i] ?? 0), 0);

export function rank(
  entries: GalleryIndex["entries"],
  vector: readonly number[],
  limit = 5,
): Match[] {
  return entries
    .map((entry) => ({ artworkId: entry.artworkId, similarity: dot(entry.vector, vector) }))
    .sort((a, b) => b.similarity - a.similarity)
    .slice(0, limit);
}

export interface Recognition {
  match: Match | null;
  candidates: Match[];
}

export function recognize(index: GalleryIndex, vector: readonly number[]): Recognition {
  const candidates = rank(index.entries, vector, 3);
  const best = candidates[0];
  return { match: best && best.similarity >= index.threshold ? best : null, candidates };
}

export const INDEX_FILE = new URL("./gallery-index.json", import.meta.url);
