import { useEffect, useRef } from "react";
import { ART_PX, drawSprite, type Palette, type Sprite } from "./pixels.ts";

const ICON_SCALE = 2;

export function SpriteIcon({
  sprite,
  palette,
  label,
}: {
  sprite: Sprite;
  palette: Palette;
  label: string;
}) {
  const ref = useRef<HTMLCanvasElement>(null);
  const width = Math.max(...sprite.map((row) => row.length)) * ART_PX;
  const height = sprite.length * ART_PX;

  useEffect(() => {
    const ctx = ref.current?.getContext("2d");
    if (!ctx) return;
    ctx.setTransform(ICON_SCALE, 0, 0, ICON_SCALE, 0, 0);
    ctx.clearRect(0, 0, width, height);
    drawSprite(ctx, sprite, palette, 0, 0);
  }, [sprite, palette, width, height]);

  return (
    <canvas
      ref={ref}
      width={width * ICON_SCALE}
      height={height * ICON_SCALE}
      className="sprite-icon"
      role="img"
      aria-label={label}
    />
  );
}
