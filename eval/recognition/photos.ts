import sharp from "sharp";

export type Random = () => number;

export function seeded(seed: number): Random {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const between = (random: Random, min: number, max: number) => min + random() * (max - min);

export const DISTORTIONS = ["crop", "angle", "glare", "dim", "blur", "wall"] as const;
export type Distortion = (typeof DISTORTIONS)[number];

const MAX_SIDE = 640;
const GREY = { r: 120, g: 118, b: 112 };

async function size(image: Buffer) {
  const { width = 1, height = 1 } = await sharp(image).metadata();
  return { width, height };
}

async function crop(image: Buffer, random: Random): Promise<Buffer> {
  const { width, height } = await size(image);
  const keep = between(random, 0.6, 0.85);
  const w = Math.round(width * Math.sqrt(keep));
  const h = Math.round(height * Math.sqrt(keep));
  const left = Math.round(between(random, 0, width - w));
  const top = Math.round(between(random, 0, height - h));
  return sharp(image)
    .extract({ left, top, width: w, height: h })
    .rotate(between(random, -6, 6), { background: GREY })
    .toBuffer();
}

async function angle(image: Buffer, random: Random): Promise<Buffer> {
  const shear = between(random, 0.08, 0.2) * (random() < 0.5 ? -1 : 1);
  const squash = between(random, 0.75, 0.95);
  const skewed = await sharp(image)
    .affine(
      [
        [squash, shear],
        [0, 1],
      ],
      { background: GREY },
    )
    .toBuffer();
  const { width, height } = await size(skewed);
  const w = Math.round(width * 0.9);
  const h = Math.round(height * 0.9);
  return sharp(skewed)
    .extract({
      left: Math.round((width - w) / 2),
      top: Math.round((height - h) / 2),
      width: w,
      height: h,
    })
    .toBuffer();
}

async function glare(image: Buffer, random: Random): Promise<Buffer> {
  const { width, height } = await size(image);
  const cx = Math.round(between(random, 0.2, 0.8) * width);
  const cy = Math.round(between(random, 0.2, 0.8) * height);
  const r = Math.round(between(random, 0.2, 0.4) * Math.min(width, height));
  const strength = between(random, 0.6, 0.95).toFixed(2);
  const svg = `<svg width="${width}" height="${height}"><defs><radialGradient id="g"><stop offset="0" stop-color="white" stop-opacity="${strength}"/><stop offset="1" stop-color="white" stop-opacity="0"/></radialGradient></defs><circle cx="${cx}" cy="${cy}" r="${r}" fill="url(#g)"/></svg>`;
  return sharp(image)
    .composite([{ input: Buffer.from(svg), blend: "over" }])
    .toBuffer();
}

async function dim(image: Buffer, random: Random): Promise<Buffer> {
  return sharp(image)
    .modulate({ brightness: between(random, 0.4, 0.6), saturation: between(random, 0.7, 0.9) })
    .jpeg({ quality: Math.round(between(random, 25, 40)) })
    .toBuffer();
}

async function blur(image: Buffer, random: Random): Promise<Buffer> {
  return sharp(image)
    .blur(between(random, 2, 3.5))
    .toBuffer();
}

async function wall(image: Buffer, random: Random): Promise<Buffer> {
  const { width, height } = await size(image);
  const frame = Math.round(Math.min(width, height) * 0.05);
  const framed = await sharp(image)
    .extend({
      top: frame,
      bottom: frame,
      left: frame,
      right: frame,
      background: { r: 92, g: 70, b: 38 },
    })
    .toBuffer();
  const scale = between(random, 0.5, 0.75);
  const fw = Math.round((width + 2 * frame) * scale);
  const fh = Math.round((height + 2 * frame) * scale);
  const small = await sharp(framed).resize(fw, fh).toBuffer();
  const shade = Math.round(between(random, 170, 230));
  return sharp({
    create: { width, height, channels: 3, background: { r: shade, g: shade - 6, b: shade - 18 } },
  })
    .composite([
      {
        input: small,
        left: Math.round(between(random, 0, Math.max(0, width - fw))),
        top: Math.round(between(random, 0, Math.max(0, height - fh))),
      },
    ])
    .jpeg()
    .toBuffer();
}

const APPLY: Record<Distortion, (image: Buffer, random: Random) => Promise<Buffer>> = {
  crop,
  angle,
  glare,
  dim,
  blur,
  wall,
};

export async function phonePhoto(
  image: Buffer,
  distortion: Distortion,
  random: Random,
): Promise<Buffer> {
  const distorted = await APPLY[distortion](image, random);
  return sharp(distorted)
    .resize(MAX_SIDE, MAX_SIDE, { fit: "inside" })
    .jpeg({ quality: Math.round(between(random, 55, 85)) })
    .toBuffer();
}
