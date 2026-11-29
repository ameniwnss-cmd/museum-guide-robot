import data from "./artworks.json" with { type: "json" };
import { type Artwork, Collection } from "./schema.ts";

export * from "./schema.ts";
export { htmlToText } from "./text.ts";

export const collection: Collection = Collection.parse(data);

const byId = new Map(collection.artworks.map((artwork) => [artwork.id, artwork]));

export function artworkById(id: number): Artwork | undefined {
  return byId.get(id);
}

export const AIC_GALLERIES = [
  { id: "gallery-201", galleryId: 2147483643, name: "Gallery 201" },
  { id: "gallery-240", galleryId: 2147478672, name: "Gallery 240" },
  { id: "gallery-241", galleryId: 2147479705, name: "Gallery 241" },
  { id: "gallery-242", galleryId: 2147479704, name: "Gallery 242" },
  { id: "gallery-243", galleryId: 2147479703, name: "Gallery 243" },
] as const;

export function aicGalleryName(id: string): string {
  return AIC_GALLERIES.find((gallery) => gallery.id === id)?.name ?? id;
}

export function highlights(): Artwork[] {
  return collection.artworks.filter((artwork) => artwork.highlight);
}

export function imageUrl(artwork: Artwork, width = 843): string | null {
  if (!artwork.imageId) return null;
  return `https://www.artic.edu/iiif/2/${artwork.imageId}/full/${width},/0/default.jpg`;
}
