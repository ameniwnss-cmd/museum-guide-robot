import { access, mkdir, writeFile } from "node:fs/promises";
import { z } from "zod";

export const NEGATIVE_DIR = new URL("./negatives/", import.meta.url);
export const NEGATIVE_LIST = new URL("./negatives.json", import.meta.url);

const USER_AGENT = "museum-guide-robot/0.1 (student project)";
const PAUSE_MS = 1_000;

const TITLES = [
  "Mona Lisa",
  "The Starry Night",
  "Café Terrace at Night",
  "Impression, Sunrise",
  "Woman with a Parasol – Madame Monet and Her Son",
  "Bal du moulin de la Galette",
  "Luncheon of the Boating Party",
  "Bathers at Asnières",
  "Olympia",
  "The Floor Scrapers",
  "The Cradle",
  "Where Do We Come From? What Are We? Where Are We Going?",
  "Girl with a Pearl Earring",
  "The Milkmaid",
  "The Night Watch",
  "The Kiss",
  "The Birth of Venus",
  "The Hay Wain",
];

export const Negative = z.object({ title: z.string(), file: z.string(), page: z.url() });
export type Negative = z.infer<typeof Negative>;

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

async function get(url: string): Promise<Response> {
  for (let attempt = 0; ; attempt++) {
    const response = await fetch(url, { headers: { "user-agent": USER_AGENT } });
    if (response.ok) return response;
    if (response.status !== 429 || attempt >= 5) throw new Error(`${response.status} for ${url}`);
    await sleep((Number(response.headers.get("retry-after")) || 2 ** attempt * 5) * 1000);
  }
}

const slug = (title: string) =>
  title
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "");

async function main() {
  const labels = TITLES.map((t) => `"${t}"@en`).join(" ");
  const query = `SELECT ?label ?image WHERE { VALUES ?label { ${labels} } ?item rdfs:label ?label ; wdt:P31 wd:Q3305213 ; wdt:P18 ?image . }`;
  const body = (await (
    await get(`https://query.wikidata.org/sparql?format=json&query=${encodeURIComponent(query)}`)
  ).json()) as { results: { bindings: { label: { value: string }; image: { value: string } }[] } };

  const chosen = new Map<string, string>();
  for (const row of body.results.bindings) {
    if (!chosen.has(row.label.value)) chosen.set(row.label.value, row.image.value);
  }
  await mkdir(NEGATIVE_DIR, { recursive: true });
  const negatives: Negative[] = [];
  for (const [title, filePath] of chosen) {
    const file = decodeURIComponent(filePath.split("/Special:FilePath/")[1] ?? "");
    const params = new URLSearchParams({
      action: "query",
      format: "json",
      prop: "imageinfo",
      iiprop: "url",
      iiurlwidth: "512",
      titles: `File:${file}`,
    });
    const info = (await (
      await get(`https://commons.wikimedia.org/w/api.php?${params}`)
    ).json()) as {
      query: {
        pages: Record<string, { imageinfo?: { thumburl: string; descriptionurl: string }[] }>;
      };
    };
    const image = Object.values(info.query.pages)[0]?.imageinfo?.[0];
    if (!image) continue;
    const target = new URL(`${slug(title)}.jpg`, NEGATIVE_DIR);
    const present = await access(target).then(
      () => true,
      () => false,
    );
    if (!present) {
      await writeFile(target, new Uint8Array(await (await get(image.thumburl)).arrayBuffer()));
    }
    negatives.push({ title, file: `${slug(title)}.jpg`, page: image.descriptionurl });
    process.stdout.write(`${title}\n`);
    await sleep(PAUSE_MS);
  }
  await writeFile(NEGATIVE_LIST, `${JSON.stringify(negatives, null, 2)}\n`);
  process.stdout.write(`${negatives.length} of ${TITLES.length} paintings found\n`);
}

if (import.meta.main) await main();
