import { collection } from "@museum/collection";
import { describe, expect, it } from "vitest";
import { chunkArtwork, chunkCollection, cleanText, splitParagraphs } from "./chunks.ts";

const artwork = collection.artworks.find((a) => a.description && a.artist);
if (!artwork) throw new Error("collection has no described artwork");
const place = "On view in this room, on the west wall";

describe("cleanText", () => {
  it("rejoins words broken around typographic ligatures", () => {
    expect(cleanText("a \uFB02 oral bedspread and the \uFB01gure")).toBe(
      "a floral bedspread and the figure",
    );
  });

  it("keeps a ligature that ends a word", () => {
    expect(cleanText("the cli\uFB00 Rises")).toBe("the cliff Rises");
  });
});

describe("splitParagraphs", () => {
  const words = (n: number, w: string) => Array.from({ length: n }, () => w).join(" ");

  it("merges short paragraphs into one section", () => {
    expect(splitParagraphs("One two.\n\nThree four.")).toEqual(["One two. Three four."]);
  });

  it("starts a new section when the word budget is exceeded", () => {
    const sections = splitParagraphs(`${words(100, "a")}\n\n${words(100, "b")}`, 150);
    expect(sections).toHaveLength(2);
    expect(sections[1]?.startsWith("b")).toBe(true);
  });

  it("never splits inside a paragraph", () => {
    expect(splitParagraphs(words(400, "a"), 150)).toHaveLength(1);
  });
});

describe("chunkArtwork", () => {
  const chunks = chunkArtwork(artwork, place);

  it("starts with a facts chunk naming the artist and where it hangs", () => {
    const [facts] = chunks;
    expect(facts?.kind).toBe("facts");
    expect(facts?.content).toContain(artwork.title);
    expect(facts?.content).toContain(place);
  });

  it("prefixes every description chunk with the title and artist", () => {
    for (const chunk of chunks.filter((c) => c.kind === "description")) {
      expect(chunk.content.startsWith(`${artwork.title}, by ${artwork.artist}.`)).toBe(true);
    }
  });

  it("derives a stable id and a content hash", () => {
    expect(chunks[0]?.id).toBe(`${artwork.id}:facts:0`);
    expect(chunkArtwork(artwork, place)[0]?.hash).toBe(chunks[0]?.hash);
  });
});

describe("chunkCollection", () => {
  const chunks = chunkCollection(collection.artworks, () => null);

  it("gives every artwork a facts chunk", () => {
    const withFacts = new Set(chunks.filter((c) => c.kind === "facts").map((c) => c.artworkId));
    expect(withFacts.size).toBe(collection.artworks.length);
  });

  it("produces unique ids", () => {
    expect(new Set(chunks.map((c) => c.id)).size).toBe(chunks.length);
  });
});
