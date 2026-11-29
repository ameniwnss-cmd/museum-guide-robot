import { access, mkdir, writeFile } from "node:fs/promises";
import { collection } from "@museum/collection";
import { z } from "zod";
import { IMAGE_DIR, SOURCES_FILE, type Source } from "../src/sources.ts";

const USER_AGENT = "museum-guide-robot/0.1 (student project)";
const WIDTH = 512;
const PAUSE_MS = 1_000;
const BATCH = 50;
const RETRIES = 5;

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

async function get(url: string): Promise<Response> {
  for (let attempt = 0; ; attempt++) {
    const response = await fetch(url, { headers: { "user-agent": USER_AGENT } });
    if (response.ok) return response;
    if (response.status !== 429 || attempt >= RETRIES) {
      throw new Error(`${response.status} for ${url}`);
    }
    const wait = Number(response.headers.get("retry-after")) || 2 ** attempt * 5;
    process.stdout.write(`rate limited, waiting ${wait} s
`);
    await sleep(wait * 1000);
  }
}

const exists = (url: URL) =>
  access(url).then(
    () => true,
    () => false,
  );

const Bindings = z.object({
  results: z.object({
    bindings: z.array(
      z.object({ aic: z.object({ value: z.string() }), image: z.object({ value: z.string() }) }),
    ),
  }),
});

async function commonsFiles(): Promise<Map<number, string>> {
  const ids = collection.artworks.map((a) => `"${a.id}"`).join(" ");
  const query = `SELECT ?aic ?image WHERE { VALUES ?aic { ${ids} } ?item wdt:P4610 ?aic ; wdt:P18 ?image . }`;
  const url = `https://query.wikidata.org/sparql?format=json&query=${encodeURIComponent(query)}`;
  const { results } = Bindings.parse(await (await get(url)).json());
  const files = new Map<number, string>();
  for (const row of results.bindings) {
    const id = Number(row.aic.value);
    const name = decodeURIComponent(row.image.value.split("/Special:FilePath/")[1] ?? "");
    if (name && !files.has(id)) files.set(id, name);
  }
  return files;
}

const ImageInfo = z.object({
  query: z.object({
    pages: z.record(
      z.string(),
      z.object({
        title: z.string(),
        imageinfo: z
          .array(
            z.object({
              thumburl: z.string(),
              descriptionurl: z.string(),
              extmetadata: z.record(z.string(), z.object({ value: z.unknown() })).optional(),
            }),
          )
          .optional(),
      }),
    ),
  }),
});

const plain = (value: unknown) =>
  String(value ?? "")
    .replace(/<[^>]+>/g, "")
    .replace(/\s+/g, " ")
    .trim();

interface Described {
  thumb: string;
  page: string;
  license: string;
  licenseUrl: string | null;
  author: string | null;
}

async function describeAll(files: readonly string[]): Promise<Map<string, Described>> {
  const described = new Map<string, Described>();
  for (let i = 0; i < files.length; i += BATCH) {
    const params = new URLSearchParams({
      action: "query",
      format: "json",
      prop: "imageinfo",
      iiprop: "url|extmetadata",
      iiurlwidth: String(WIDTH),
      iiextmetadatafilter: "LicenseShortName|LicenseUrl|Artist",
      titles: files
        .slice(i, i + BATCH)
        .map((file) => `File:${file}`)
        .join("|"),
    });
    const body = ImageInfo.parse(
      await (await get(`https://commons.wikimedia.org/w/api.php?${params}`)).json(),
    );
    for (const page of Object.values(body.query.pages)) {
      const info = page.imageinfo?.[0];
      if (!info) continue;
      const meta = info.extmetadata ?? {};
      described.set(page.title.replace(/^File:/, "").replaceAll("_", " "), {
        thumb: info.thumburl,
        page: info.descriptionurl,
        license: plain(meta.LicenseShortName?.value) || "unknown",
        licenseUrl: plain(meta.LicenseUrl?.value) || null,
        author: plain(meta.Artist?.value) || null,
      });
    }
    await sleep(PAUSE_MS);
  }
  return described;
}

await mkdir(IMAGE_DIR, { recursive: true });
const files = await commonsFiles();
const described = await describeAll([...files.values()]);
const sources: Source[] = [];
for (const artwork of collection.artworks) {
  const file = files.get(artwork.id);
  const info = file ? described.get(file.replaceAll("_", " ")) : undefined;
  if (!file || !info) continue;
  const target = new URL(`${artwork.id}.jpg`, IMAGE_DIR);
  if (!(await exists(target))) {
    await writeFile(target, new Uint8Array(await (await get(info.thumb)).arrayBuffer()));
    await sleep(PAUSE_MS);
  }
  sources.push({
    artworkId: artwork.id,
    file,
    page: info.page,
    license: info.license,
    licenseUrl: info.licenseUrl,
    author: info.author,
  });
  process.stdout.write(`${artwork.id} ${info.license}
`);
}
await writeFile(
  SOURCES_FILE,
  `${JSON.stringify(sources, null, 2)}
`,
);
process.stdout.write(`${sources.length} of ${collection.artworks.length} artworks have an image
`);
