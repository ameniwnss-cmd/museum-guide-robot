import { describe, expect, it } from "vitest";
import highlightIds from "./highlights.json" with { type: "json" };
import {
  AIC_GALLERIES,
  aicGalleryName,
  artworkById,
  collection,
  highlights,
  imageUrl,
} from "./index.ts";

describe("collection", () => {
  it("records the real Art Institute gallery of every artwork", () => {
    const galleries = new Set<string>(AIC_GALLERIES.map((g) => g.id));
    for (const artwork of collection.artworks) expect(galleries).toContain(artwork.aicGallery);
    expect(aicGalleryName("gallery-241")).toBe("Gallery 241");
  });

  it("marks exactly the curated highlights", () => {
    expect(
      highlights()
        .map((a) => a.id)
        .sort(),
    ).toEqual([...highlightIds].sort());
  });

  it("has a full description and an image for every highlight", () => {
    for (const artwork of highlights()) {
      expect(artwork.description, artwork.title).not.toBeNull();
      expect(artwork.imageId, artwork.title).not.toBeNull();
    }
  });

  it("keeps descriptions as plain text", () => {
    for (const artwork of collection.artworks) {
      expect(artwork.description ?? "").not.toMatch(/<[a-z/][^>]*>|&[a-z]+;/i);
    }
  });

  it("credits the source and its license", () => {
    expect(collection.source).toMatch(/Art Institute of Chicago/);
    expect(collection.license).toMatch(/Creative Commons/);
  });
});

describe("lookups", () => {
  it("finds an artwork by id", () => {
    expect(artworkById(27992)?.title).toBe("A Sunday on La Grande Jatte — 1884");
    expect(artworkById(1)).toBeUndefined();
  });

  it("builds an IIIF image URL at the requested width", () => {
    const artwork = artworkById(27992);
    expect(artwork && imageUrl(artwork, 400)).toMatch(
      /^https:\/\/www\.artic\.edu\/iiif\/2\/[0-9a-f-]+\/full\/400,\/0\/default\.jpg$/,
    );
  });
});
