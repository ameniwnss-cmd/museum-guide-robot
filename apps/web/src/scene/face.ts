import type { Expression } from "@museum/protocol";

export type Face = Expression | "asleep" | "alarm" | "offline";

const GLOW = "#7ff0e0";
const TINTS: Partial<Record<Face, string>> = {
  alarm: "#ff6b5e",
  sad: "#ffd27a",
  offline: "#5b6b70",
};
const EYE_GAP = 58;

function line(ctx: CanvasRenderingContext2D, width: number, draw: () => void) {
  ctx.lineWidth = width;
  ctx.lineCap = "round";
  ctx.beginPath();
  draw();
  ctx.stroke();
}

function eyes(ctx: CanvasRenderingContext2D, face: Face, time: number, walking: boolean) {
  const { width, height } = ctx.canvas;
  const blink = time % 4.2 < 0.12 ? 0.12 : 1;
  const glance = walking ? 0 : Math.sin(time * 0.7) * 8;
  for (const side of [-1, 1]) {
    const x = width / 2 + side * EYE_GAP + glance + (face === "thinking" ? 14 : 0);
    const y = height * (face === "thinking" ? 0.36 : 0.44);
    if (face === "asleep" || face === "offline") {
      line(ctx, 8, () => {
        ctx.moveTo(x - 22, y);
        ctx.lineTo(x + 22, y);
      });
    } else if (face === "happy") {
      line(ctx, 10, () => ctx.arc(x, y + 10, 22, Math.PI * 1.1, Math.PI * 1.9));
    } else {
      const wide = face === "listening" || face === "surprised" || face === "alarm";
      const eyeHeight = (wide ? 70 : face === "thinking" ? 40 : 58) * blink;
      ctx.beginPath();
      ctx.roundRect(x - 20, y - eyeHeight / 2, 40, eyeHeight, 20);
      ctx.fill();
    }
  }
}

function mouth(ctx: CanvasRenderingContext2D, face: Face, time: number) {
  const { width, height } = ctx.canvas;
  const x = width / 2;
  if (face === "speaking") {
    const open = 6 + Math.abs(Math.sin(time * 13) * Math.sin(time * 5.3)) * 18;
    ctx.beginPath();
    ctx.ellipse(x, height * 0.74, 20, open / 2 + 2, 0, 0, Math.PI * 2);
    ctx.fill();
  } else if (face === "thinking") {
    for (const i of [-1, 0, 1]) {
      ctx.globalAlpha = 0.35 + 0.65 * Math.max(0, Math.sin(time * 6 - i * 1.4));
      ctx.beginPath();
      ctx.arc(x + i * 22, height * 0.74, 6, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.globalAlpha = 1;
  } else if (face === "sad" || face === "alarm") {
    line(ctx, 7, () => ctx.arc(x, height * 0.84, 18, Math.PI * 1.2, Math.PI * 1.8));
  } else if (face === "surprised") {
    line(ctx, 7, () => ctx.arc(x, height * 0.74, 11, 0, Math.PI * 2));
  } else {
    line(ctx, 7, () => ctx.arc(x, height * 0.66, 18, Math.PI * 0.2, Math.PI * 0.8));
  }
}

export const AMI_GLOW = GLOW;
export const USHER_GLOW = "#ffc46b";

export function drawFace(
  ctx: CanvasRenderingContext2D,
  face: Face,
  time: number,
  walking: boolean,
  glow = GLOW,
) {
  const { width, height } = ctx.canvas;
  const tint = TINTS[face] ?? glow;
  ctx.clearRect(0, 0, width, height);
  ctx.shadowColor = tint;
  ctx.shadowBlur = 18;
  ctx.fillStyle = tint;
  ctx.strokeStyle = tint;
  eyes(ctx, face, time, walking);
  mouth(ctx, face, time);
  ctx.shadowBlur = 0;
  ctx.globalCompositeOperation = "destination-out";
  ctx.fillStyle = "rgba(0,0,0,0.25)";
  for (let y = 0; y < height; y += 4) ctx.fillRect(0, y, width, 1);
  ctx.globalCompositeOperation = "source-over";
}
