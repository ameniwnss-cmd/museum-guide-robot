import { readFile } from "node:fs/promises";
import { z } from "zod";

export const IMAGE_DIR = new URL("../images/", import.meta.url);
export const SOURCES_FILE = new URL("./sources.json", import.meta.url);

export const Source = z.object({
  artworkId: z.int().positive(),
  file: z.string(),
  page: z.url(),
  license: z.string(),
  licenseUrl: z.string().nullable(),
  author: z.string().nullable(),
});
export type Source = z.infer<typeof Source>;

export async function readSources(): Promise<Source[]> {
  return z.array(Source).parse(JSON.parse(await readFile(SOURCES_FILE, "utf8")));
}

export const imageFile = (artworkId: number) => new URL(`${artworkId}.jpg`, IMAGE_DIR);
