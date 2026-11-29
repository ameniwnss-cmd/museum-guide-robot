import sharp from "sharp";

const COLUMNS = 17;
const ROWS = 16;

export async function differenceHash(image: Uint8Array): Promise<number[]> {
  const pixels = await sharp(image)
    .grayscale()
    .resize(COLUMNS, ROWS, { fit: "fill" })
    .raw()
    .toBuffer();
  const bits: number[] = [];
  for (let y = 0; y < ROWS; y++) {
    for (let x = 0; x < COLUMNS - 1; x++) {
      const here = pixels[y * COLUMNS + x] ?? 0;
      const next = pixels[y * COLUMNS + x + 1] ?? 0;
      bits.push(here > next ? 1 : -1);
    }
  }
  const length = Math.sqrt(bits.length);
  return bits.map((bit) => bit / length);
}

export const hashEmbedder = { name: "difference hash", embed: differenceHash };
