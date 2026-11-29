import { Id } from "@museum/protocol";
import { z } from "zod";

const text = z.string().min(1);

export const Artwork = z.object({
  id: z.int().positive(),
  title: text,
  artist: text.nullable(),
  artistDisplay: text.nullable(),
  date: text.nullable(),
  dateStart: z.int().nullable(),
  dateEnd: z.int().nullable(),
  medium: text.nullable(),
  dimensions: text.nullable(),
  origin: text.nullable(),
  type: text.nullable(),
  style: text.nullable(),
  subjects: z.array(text),
  description: text.nullable(),
  shortDescription: text.nullable(),
  creditLine: text.nullable(),
  aicGallery: Id,
  imageId: text.nullable(),
  color: z
    .object({
      h: z.number().min(0).max(360),
      s: z.number().min(0).max(100),
      l: z.number().min(0).max(100),
    })
    .nullable(),
  url: z.url(),
  highlight: z.boolean(),
});

export const Collection = z
  .object({
    source: text,
    license: text,
    retrievedAt: z.iso.date(),
    artworks: z.array(Artwork).min(1),
  })
  .superRefine((collection, ctx) => {
    const seen = new Set<number>();
    for (const artwork of collection.artworks) {
      if (seen.has(artwork.id)) {
        ctx.addIssue({ code: "custom", message: `duplicate artwork ${artwork.id}` });
      }
      seen.add(artwork.id);
    }
  });

export type Artwork = z.infer<typeof Artwork>;
export type Collection = z.infer<typeof Collection>;
