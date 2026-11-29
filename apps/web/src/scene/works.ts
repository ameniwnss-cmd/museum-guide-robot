import { type Artwork, artworkById } from "@museum/collection";
import { type Exhibit, museum } from "@museum/venue";

export interface HungWork {
  readonly exhibit: Exhibit;
  readonly artwork: Artwork;
  readonly number: number;
}

export const hungWorks: readonly HungWork[] = museum.exhibits
  .flatMap((exhibit) => {
    const artwork = artworkById(exhibit.artworkId);
    return artwork ? [{ exhibit, artwork }] : [];
  })
  .map((work, index) => ({ ...work, number: index + 1 }));

export const workAt = (exhibitId: string | null) =>
  hungWorks.find((work) => work.exhibit.id === exhibitId);

export const workOf = (artworkId: number | null) =>
  hungWorks.find((work) => work.artwork.id === artworkId);

export const artworkImage = (artworkId: number) => `/api/artworks/${artworkId}/image`;

export function dominantColor(artwork: Artwork, lightness = 0): string {
  const { h, s, l } = artwork.color ?? { h: 35, s: 20, l: 45 };
  return `hsl(${h}, ${s}%, ${Math.min(92, Math.max(8, l + lightness))}%)`;
}

export function surname(artist: string | null): string {
  if (!artist) return "Unknown";
  const words = artist.split(" ");
  const particle = words.findIndex((word) => /^(van|de|da|von)$/.test(word));
  return particle > 0
    ? words.slice(particle + (words[particle] === "de" ? 1 : 0)).join(" ")
    : (words.at(-1) ?? artist);
}
