import { describe, expect, it } from "vitest";
import { normalize } from "./embedders.ts";
import { type GalleryIndex, rank, recognize } from "./recognizer.ts";

const index: GalleryIndex = {
  model: "test",
  threshold: 0.8,
  entries: [
    { artworkId: 1, vector: normalize([1, 0, 0]) },
    { artworkId: 2, vector: normalize([0, 1, 0]) },
    { artworkId: 3, vector: normalize([1, 1, 0]) },
  ],
};

describe("rank", () => {
  it("orders works by cosine similarity", () => {
    const ranked = rank(index.entries, normalize([1, 0.1, 0]));
    expect(ranked.map((m) => m.artworkId)).toEqual([1, 3, 2]);
    expect(ranked[0]?.similarity).toBeCloseTo(0.995, 3);
  });
});

describe("recognize", () => {
  it("names the nearest work when it is similar enough", () => {
    expect(recognize(index, normalize([0, 1, 0.05])).match?.artworkId).toBe(2);
  });

  it("declines when nothing is close, but still lists candidates", () => {
    const result = recognize(index, normalize([0, 0, 1]));
    expect(result.match).toBeNull();
    expect(result.candidates).toHaveLength(3);
  });
});

describe("normalize", () => {
  it("scales a vector to unit length and survives a zero vector", () => {
    expect(Math.hypot(...normalize([3, 4]))).toBeCloseTo(1);
    expect(normalize([0, 0])).toEqual([0, 0]);
  });
});
