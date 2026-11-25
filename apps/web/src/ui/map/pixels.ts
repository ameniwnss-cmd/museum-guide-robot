export const ART_PX = 2;
export const TILE_ART = 8;
export const TILE_PX = ART_PX * TILE_ART;

export type Sprite = readonly string[];
export type Palette = Readonly<Record<string, string>>;

export function drawSprite(
  ctx: CanvasRenderingContext2D,
  sprite: Sprite,
  palette: Palette,
  leftPx: number,
  topPx: number,
): void {
  sprite.forEach((row, y) => {
    for (let x = 0; x < row.length; x++) {
      const color = palette[row[x] ?? "."];
      if (!color) continue;
      ctx.fillStyle = color;
      ctx.fillRect(leftPx + x * ART_PX, topPx + y * ART_PX, ART_PX, ART_PX);
    }
  });
}

export function pixel(
  ctx: CanvasRenderingContext2D,
  artX: number,
  artY: number,
  color: string,
): void {
  ctx.fillStyle = color;
  ctx.fillRect(artX * ART_PX, artY * ART_PX, ART_PX, ART_PX);
}

export function block(
  ctx: CanvasRenderingContext2D,
  artX: number,
  artY: number,
  width: number,
  height: number,
  color: string,
): void {
  ctx.fillStyle = color;
  ctx.fillRect(artX * ART_PX, artY * ART_PX, width * ART_PX, height * ART_PX);
}

export function hash(a: number, b: number): number {
  let h = Math.imul(a ^ 0x9e3779b9, 0x85ebca6b) ^ Math.imul(b ^ 0xc2b2ae35, 0x27d4eb2f);
  h ^= h >>> 15;
  return (h >>> 0) / 4294967296;
}

export const VISITOR_FRAMES: readonly Sprite[] = [
  [".hhh.", ".hhh.", "sssss", "sssss", "sssss", ".lll.", ".l.l.", ".l.l.", ".k.k."],
  [".hhh.", ".hhh.", "sssss", "sssss", "sssss", ".lll.", "l...l", "l...l", "k...k"],
];

export const SKIN_TONES = ["#f1c9a5", "#d9a37a", "#a86f4c", "#6e4630"] as const;
export const SHIRT_COLORS = [
  "#e06c75",
  "#61afef",
  "#98c379",
  "#e5c07b",
  "#c678dd",
  "#56b6c2",
  "#f2f2f2",
  "#d19a66",
] as const;

export const ROBOT_SPRITE: Sprite = [
  "....a....",
  "....a....",
  ".wwwwwww.",
  "wwdddddww",
  "wdedddedw",
  "wwdddddww",
  "wwwwwwwww",
  "wrrrrrrrw",
  "wwwwwwwww",
  ".wwwwwww.",
  ".kk...kk.",
];

export const PAINTING_SPRITE: Sprite = ["ffffff", "fccccf", "fccccf", "fccccf", "ffffff"];

export const ROBOT_STATE_COLORS: Readonly<Record<string, string>> = {
  idle: "#5cc8ff",
  moving: "#e3b341",
  guiding: "#3fb950",
  paused: "#a0a8b3",
  charging: "#f0883e",
  "emergency-stop": "#f85149",
  fault: "#f85149",
  offline: "#555c66",
};
