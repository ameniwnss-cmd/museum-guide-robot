import { writeFile } from "node:fs/promises";
import { z } from "zod";
import highlights from "../src/highlights.json" with { type: "json" };
import { AIC_GALLERIES } from "../src/index.ts";
import { type Artwork, Collection } from "../src/schema.ts";
import { htmlToText } from "../src/text.ts";

const API = "https://api.artic.edu/api/v1";
const HEADERS = { "AIC-User-Agent": "museum-guide-robot (educational project)" };
const FIELDS = [
  "id",
  "title",
  "artist_title",
  "artist_display",
  "date_display",
  "date_start",
  "date_end",
  "medium_display",
  "dimensions",
  "place_of_origin",
  "artwork_type_title",
  "style_title",
  "subject_titles",
  "description",
  "short_description",
  "credit_line",
  "image_id",
  "color",
  "is_public_domain",
];

const nullableText = z
  .string()
  .nullable()
  .optional()
  .transform((value) => {
    const trimmed = value?.trim();
    return trimmed ? trimmed : null;
  });

const ApiArtwork = z.object({
  id: z.int(),
  title: z.string(),
  artist_title: nullableText,
  artist_display: nullableText,
  date_display: nullableText,
  date_start: z.int().nullable(),
  date_end: z.int().nullable(),
  medium_display: nullableText,
  dimensions: nullableText,
  place_of_origin: nullableText,
  artwork_type_title: nullableText,
  style_title: nullableText,
  subject_titles: z.array(z.string()).nullable(),
  description: z.string().nullable(),
  short_description: z.string().nullable(),
  credit_line: nullableText,
  image_id: nullableText,
  color: z.object({ h: z.number(), s: z.number(), l: z.number() }).nullable().optional(),
  is_public_domain: z.boolean(),
});

const SearchResponse = z.object({
  pagination: z.object({ total: z.int() }),
  data: z.array(ApiArtwork),
});

const InfoResponse = z.object({ info: z.object({ license_text: z.string() }) });

async function fetchGallery(galleryId: number) {
  const params = new URLSearchParams({
    "query[bool][must][0][term][gallery_id]": String(galleryId),
    "query[bool][must][1][term][is_on_view]": "true",
    fields: FIELDS.join(","),
    limit: "100",
  });
  const response = await fetch(`${API}/artworks/search?${params}`, { headers: HEADERS });
  if (!response.ok) throw new Error(`AIC API answered ${response.status} for gallery ${galleryId}`);
  const body: unknown = await response.json();
  const { pagination, data } = SearchResponse.parse(body);
  if (pagination.total > data.length) {
    throw new Error(`Gallery ${galleryId} has ${pagination.total} works; paging is not supported`);
  }
  return { data, license: InfoResponse.parse(body).info.license_text };
}

const featured = new Set<number>(highlights);
const artworks: Artwork[] = [];
const skipped: string[] = [];
let license = "";

for (const gallery of AIC_GALLERIES) {
  const result = await fetchGallery(gallery.galleryId);
  license = result.license;
  for (const work of result.data) {
    if (!work.is_public_domain) {
      skipped.push(`${work.id} ${work.title} (not public domain)`);
      continue;
    }
    artworks.push({
      id: work.id,
      title: work.title.trim(),
      artist: work.artist_title,
      artistDisplay: work.artist_display,
      date: work.date_display,
      dateStart: work.date_start,
      dateEnd: work.date_end,
      medium: work.medium_display,
      dimensions: work.dimensions,
      origin: work.place_of_origin,
      type: work.artwork_type_title,
      style: work.style_title,
      subjects: (work.subject_titles ?? []).filter((s) => s.trim().length > 0),
      description: htmlToText(work.description),
      shortDescription: htmlToText(work.short_description),
      creditLine: work.credit_line,
      aicGallery: gallery.id,
      imageId: work.image_id,
      color: work.color ? { h: work.color.h, s: work.color.s, l: work.color.l } : null,
      url: `https://www.artic.edu/artworks/${work.id}`,
      highlight: featured.has(work.id),
    });
  }
}

const missing = [...featured].filter((id) => !artworks.some((a) => a.id === id));
if (missing.length > 0)
  throw new Error(`Highlights not on view in the mapped galleries: ${missing}`);

artworks.sort((a, b) => a.aicGallery.localeCompare(b.aicGallery) || a.id - b.id);

const collection = Collection.parse({
  source: "Art Institute of Chicago public API (https://api.artic.edu)",
  license,
  retrievedAt: new Date().toISOString().slice(0, 10),
  artworks,
});

await writeFile(
  new URL("../src/artworks.json", import.meta.url),
  `${JSON.stringify(collection, null, 2)}\n`,
);

console.log(`Saved ${artworks.length} artworks, ${featured.size} highlights.`);
for (const line of skipped) console.log(`Skipped ${line}`);
