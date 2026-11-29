import { readFile, writeFile } from "node:fs/promises";
import { artworkById } from "@museum/collection";
import { percentile } from "@museum/knowledge";
import {
  type GalleryIndex,
  type ImageEmbedder,
  imageFile,
  loadClip,
  loadDino,
  rank,
  readSources,
} from "@museum/vision";
import { z } from "zod";
import { hashEmbedder } from "./hash.ts";
import { NEGATIVE_DIR, NEGATIVE_LIST, Negative } from "./negatives.ts";
import { DISTORTIONS, type Distortion, phonePhoto, seeded } from "./photos.ts";

const CALIBRATION_SEED = 101;
const TEST_SEED = 202;
const ACCEPT_PERCENTILE = 5;
const here = new URL("./", import.meta.url);
const INDEX_FILE = new URL("../../packages/vision/src/gallery-index.json", import.meta.url);

interface Photo {
  artworkId: number | null;
  label: string;
  distortion: Distortion;
  image: Buffer;
}

async function photos(
  originals: Map<number, Buffer>,
  negatives: Map<string, Buffer>,
  seed: number,
): Promise<Photo[]> {
  const random = seeded(seed);
  const result: Photo[] = [];
  for (const [artworkId, image] of originals) {
    for (const distortion of DISTORTIONS) {
      result.push({
        artworkId,
        label: String(artworkId),
        distortion,
        image: await phonePhoto(image, distortion, random),
      });
    }
  }
  for (const [title, image] of negatives) {
    for (const distortion of DISTORTIONS) {
      result.push({
        artworkId: null,
        label: title,
        distortion,
        image: await phonePhoto(image, distortion, random),
      });
    }
  }
  return result;
}

interface Scored {
  photo: Photo;
  ranked: { artworkId: number; similarity: number }[];
}

async function score(embedder: ImageEmbedder, index: GalleryIndex["entries"], set: Photo[]) {
  const started = performance.now();
  const scored: Scored[] = [];
  for (const photo of set) {
    scored.push({ photo, ranked: rank(index, await embedder.embed(photo.image), 5) });
  }
  return { scored, msPerPhoto: (performance.now() - started) / set.length };
}

const top1 = (s: Scored) => s.ranked[0]?.artworkId === s.photo.artworkId;
const top5 = (s: Scored) => s.ranked.some((r) => r.artworkId === s.photo.artworkId);
const share = (items: Scored[], test: (s: Scored) => boolean) =>
  items.length === 0 ? 0 : items.filter(test).length / items.length;

const sources = await readSources();
const originals = new Map<number, Buffer>();
for (const source of sources) {
  originals.set(source.artworkId, await readFile(imageFile(source.artworkId)));
}
const negativeList = z.array(Negative).parse(JSON.parse(await readFile(NEGATIVE_LIST, "utf8")));
const negatives = new Map<string, Buffer>();
for (const negative of negativeList) {
  negatives.set(negative.title, await readFile(new URL(negative.file, NEGATIVE_DIR)));
}

const calibrationSet = (await photos(originals, new Map(), CALIBRATION_SEED)).filter(
  (p) => p.artworkId !== null,
);
const testSet = await photos(originals, negatives, TEST_SEED);

const embedders: ImageEmbedder[] = [hashEmbedder, await loadClip(), await loadDino()];
const rows = [];
for (const embedder of embedders) {
  const entries: GalleryIndex["entries"] = [];
  for (const [artworkId, image] of originals) {
    entries.push({ artworkId, vector: await embedder.embed(image) });
  }
  const calibration = await score(embedder, entries, calibrationSet);
  const threshold = percentile(
    calibration.scored.filter(top1).map((s) => s.ranked[0]?.similarity ?? 0),
    ACCEPT_PERCENTILE,
  );
  const test = await score(embedder, entries, testSet);
  const present = test.scored.filter((s) => s.photo.artworkId !== null);
  const absent = test.scored.filter((s) => s.photo.artworkId === null);
  const accepted = (s: Scored) => (s.ranked[0]?.similarity ?? 0) >= threshold;
  const confusions = new Map<string, number>();
  for (const s of present.filter((x) => !top1(x))) {
    const key = `${artworkById(s.photo.artworkId ?? 0)?.title} → ${artworkById(s.ranked[0]?.artworkId ?? 0)?.title}`;
    confusions.set(key, (confusions.get(key) ?? 0) + 1);
  }
  rows.push({
    name: embedder.name,
    calibrationTop1: share(calibration.scored, top1),
    threshold,
    top1: share(present, top1),
    top5: share(present, top5),
    byDistortion: Object.fromEntries(
      DISTORTIONS.map((d) => [
        d,
        share(
          present.filter((s) => s.photo.distortion === d),
          top1,
        ),
      ]),
    ),
    recognised: share(present, (s) => top1(s) && accepted(s)),
    misidentified: share(present, (s) => !top1(s) && accepted(s)),
    rejected: share(present, (s) => !accepted(s)),
    absentRejected: share(absent, (s) => !accepted(s)),
    absentAccepted: absent.filter(accepted).map((s) => s.photo.label),
    msPerPhoto: test.msPerPhoto,
    confusions: [...confusions].sort((a, b) => b[1] - a[1]).slice(0, 5),
    entries,
  });
  process.stdout.write(`${embedder.name} done\n`);
}

const chosen = rows.reduce((best, row) =>
  row.calibrationTop1 > best.calibrationTop1 ? row : best,
);
const index: GalleryIndex = {
  model: chosen.name,
  threshold: chosen.threshold,
  entries: chosen.entries.map((e) => ({
    artworkId: e.artworkId,
    vector: e.vector.map((v) => Number(v.toFixed(6))),
  })),
};
await writeFile(INDEX_FILE, `${JSON.stringify(index)}\n`);

const pct = (v: number) => `${(v * 100).toFixed(1)}%`;
const present = testSet.filter((p) => p.artworkId !== null).length;
const absent = testSet.length - present;
const report = `# Artwork recognition

A visitor photographs a painting and the robot names it. Each photo is turned into an embedding and compared with embeddings of the ${originals.size} two-dimensional works that have a public-domain or openly licensed image on Wikimedia Commons; the nearest one wins if it is similar enough.

Real visitor photos are not available, so test photos are generated from the reference images in six ways: cropped and tilted, shot at an angle, with glare, in dim light with heavy compression, blurred, and small on a wall inside a frame. ${present} test photos come from the collection and ${absent} from ${negatives.size} famous paintings that hang elsewhere, several by the same artists. The acceptance threshold for each model is set on a separate calibration set (different random distortions) so that ${100 - ACCEPT_PERCENTILE}% of correct matches clear it, and the deployed model is the one with the best calibration accuracy.

## Finding the right work

| Model | Top-1 | Top-5 | ${DISTORTIONS.join(" | ")} | Time per photo |
| --- | --- | --- | ${DISTORTIONS.map(() => "---").join(" | ")} | --- |
${rows
  .map(
    (r) =>
      `| ${r.name}${r === chosen ? " (deployed)" : ""} | ${pct(r.top1)} | ${pct(r.top5)} | ${DISTORTIONS.map((d) => pct(r.byDistortion[d] ?? 0)).join(" | ")} | ${Math.round(r.msPerPhoto)} ms |`,
  )
  .join("\n")}

## Knowing when a painting is not here

| Model | Threshold | Recognised | Wrong work named | Turned away | Outside paintings turned away |
| --- | --- | --- | --- | --- | --- |
${rows
  .map(
    (r) =>
      `| ${r.name} | ${r.threshold.toFixed(3)} | ${pct(r.recognised)} | ${pct(r.misidentified)} | ${pct(r.rejected)} | ${pct(r.absentRejected)} |`,
  )
  .join("\n")}

Outside paintings the deployed model still accepted: ${[...new Set(chosen.absentAccepted)].join(", ") || "none"}.

## Most common mix-ups (deployed model)

${chosen.confusions.map(([pair, count]) => `- ${pair} (${count})`).join("\n") || "None."}

The difference hash compares coarse brightness patterns and is the non-learned baseline. Sculptures and ceramics are not covered: recognising a three-dimensional object from any side is a different problem, and nine works without a suitable image are left out.
`;
await writeFile(new URL("results.md", here), report);
await writeFile(
  new URL("results.json", here),
  `${JSON.stringify(
    rows.map(({ entries: _entries, ...rest }) => rest),
    null,
    2,
  )}\n`,
);
process.stdout.write(report);
