import { readFile } from "node:fs/promises";
import { type ImageEmbedder, loadClip, loadDino } from "./embedders.ts";
import { GalleryIndex, INDEX_FILE, type Recognition, recognize } from "./recognizer.ts";

const LOADERS: Record<string, () => Promise<ImageEmbedder>> = {
  "dinov2-small": loadDino,
  "clip-vit-base-patch32": loadClip,
};

export interface ArtworkRecognizer {
  readonly model: string;
  recognize(image: Uint8Array): Promise<Recognition>;
}

export async function loadRecognizer(file: URL = INDEX_FILE): Promise<ArtworkRecognizer> {
  const index = GalleryIndex.parse(JSON.parse(await readFile(file, "utf8")));
  const load = LOADERS[index.model];
  if (!load) throw new Error(`no loader for ${index.model}`);
  const embedder = await load();
  return {
    model: index.model,
    recognize: async (image) => recognize(index, await embedder.embed(image)),
  };
}
