import data from "./artworks.json" with { type: "json" };
import { type Artwork, Collection } from "./schema.ts";

export * from "./schema.ts";
export { htmlToText } from "./text.ts";

export const collection: Collection = Collection.parse(data);

const byId = new Map(collection.artworks.map((artwork) => [artwork.id, artwork]));

export function artworkById(id: number): Artwork | undefined {
  return byId.get(id);
}

export function artworksInRoom(roomId: string): Artwork[] {
  return collection.artworks.filter((artwork) => artwork.roomId === roomId);
}

export function highlights(): Artwork[] {
  return collection.artworks.filter((artwork) => artwork.highlight);
}

export function imageUrl(artwork: Artwork, width = 843): string | null {
  if (!artwork.imageId) return null;
  return `https://www.artic.edu/iiif/2/${artwork.imageId}/full/${width},/0/default.jpg`;
}
