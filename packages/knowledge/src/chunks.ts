import { createHash } from "node:crypto";
import type { Artwork } from "@museum/collection";

export type ChunkKind = "facts" | "description";

export interface Chunk {
  id: string;
  artworkId: number;
  kind: ChunkKind;
  position: number;
  content: string;
  hash: string;
}

const MAX_WORDS = 180;

export function cleanText(text: string): string {
  return text
    .replace(/([ﬀ-ﬆ]) (?=\p{Ll})/gu, "$1")
    .normalize("NFKC")
    .replace(/[ \t]+\n/g, "\n")
    .trim();
}

function wordCount(text: string): number {
  return text.split(/\s+/).filter(Boolean).length;
}

export function splitParagraphs(text: string, maxWords = MAX_WORDS): string[] {
  const paragraphs = cleanText(text)
    .split(/\n{2,}/)
    .map((p) => p.replace(/\s+/g, " ").trim())
    .filter(Boolean);

  const sections: string[] = [];
  let current = "";
  for (const paragraph of paragraphs) {
    const merged = current ? `${current} ${paragraph}` : paragraph;
    if (current && wordCount(merged) > maxWords) {
      sections.push(current);
      current = paragraph;
    } else {
      current = merged;
    }
  }
  if (current) sections.push(current);
  return sections;
}

function heading(artwork: Artwork): string {
  return artwork.artist ? `${artwork.title}, by ${artwork.artist}` : artwork.title;
}

export function factsText(artwork: Artwork, place: string | null): string {
  const lines = [
    `${artwork.title}${artwork.date ? ` (${artwork.date})` : ""}`,
    artwork.artistDisplay ? `Artist: ${artwork.artistDisplay}` : "Artist: unknown",
    artwork.type ? `Type: ${artwork.type}` : null,
    artwork.medium ? `Medium: ${artwork.medium}` : null,
    artwork.dimensions ? `Dimensions: ${artwork.dimensions}` : null,
    artwork.style ? `Style: ${artwork.style}` : null,
    artwork.origin ? `Made in: ${artwork.origin}` : null,
    artwork.subjects.length > 0 ? `Subjects: ${artwork.subjects.join(", ")}` : null,
    artwork.creditLine ? `Credit: ${artwork.creditLine}` : null,
    place,
  ];
  return cleanText(lines.filter((line): line is string => line !== null).join("\n"));
}

function hash(content: string): string {
  return createHash("sha256").update(content).digest("hex").slice(0, 16);
}

export function chunkArtwork(artwork: Artwork, place: string | null): Chunk[] {
  const chunk = (kind: ChunkKind, position: number, content: string): Chunk => ({
    id: `${artwork.id}:${kind}:${position}`,
    artworkId: artwork.id,
    kind,
    position,
    content,
    hash: hash(content),
  });

  const body = artwork.description ?? artwork.shortDescription;
  const sections = body ? splitParagraphs(body) : [];
  return [
    chunk("facts", 0, factsText(artwork, place)),
    ...sections.map((section, i) => chunk("description", i, `${heading(artwork)}. ${section}`)),
  ];
}

export function chunkCollection(
  artworks: readonly Artwork[],
  placeOf: (artwork: Artwork) => string | null,
): Chunk[] {
  return artworks.flatMap((artwork) => chunkArtwork(artwork, placeOf(artwork)));
}
