import { museum } from "@museum/venue";
import { describe, expect, it } from "vitest";
import highlightIds from "./highlights.json" with { type: "json" };
import { artworkById, artworksInRoom, collection, highlights, imageUrl } from "./index.ts";

describe("collection", () => {
  it("places every artwork in a public gallery of the venue", () => {
    const publicRooms = new Set(museum.rooms.filter((r) => r.public).map((r) => r.id));
    for (const artwork of collection.artworks) expect(publicRooms).toContain(artwork.roomId);
  });

  it("has artworks in every public gallery", () => {
    for (const room of museum.rooms.filter((r) => r.public)) {
      expect(artworksInRoom(room.id).length).toBeGreaterThan(0);
    }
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
