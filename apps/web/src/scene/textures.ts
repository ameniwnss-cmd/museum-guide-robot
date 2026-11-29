import * as THREE from "three";

function seeded(seed: number) {
  let state = seed;
  return () => {
    state = (state * 16807) % 2147483647;
    return (state - 1) / 2147483646;
  };
}

function draw(width: number, height: number, paint: (ctx: CanvasRenderingContext2D) => void) {
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext("2d");
  if (ctx) paint(ctx);
  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.anisotropy = 8;
  return texture;
}

function tiled(texture: THREE.Texture, x: number, y: number) {
  texture.wrapS = THREE.RepeatWrapping;
  texture.wrapT = THREE.RepeatWrapping;
  texture.repeat.set(x, y);
  return texture;
}

export function parquetTexture() {
  const random = seeded(42);
  const plank = { width: 64, length: 256 };
  const texture = draw(1024, 1024, (ctx) => {
    for (let y = -plank.length; y < 1024 + plank.length; y += plank.length / 2) {
      for (let x = 0; x < 1024; x += plank.width) {
        const top = y + ((x / plank.width) % 2 === 1 ? plank.length / 4 : 0);
        ctx.fillStyle = `hsl(${26 + random() * 6} ${38 + random() * 10}% ${32 + random() * 10}%)`;
        ctx.fillRect(x + 1, top + 1, plank.width - 2, plank.length / 2 - 2);
        ctx.strokeStyle = "rgba(40,22,10,0.18)";
        for (let grain = 0; grain < 4; grain++) {
          const start = x + 6 + random() * (plank.width - 12);
          ctx.beginPath();
          ctx.moveTo(start, top);
          ctx.lineTo(start + (random() - 0.5) * 6, top + plank.length / 2);
          ctx.stroke();
        }
      }
    }
  });
  return tiled(texture, 5, 7);
}

export function plasterTexture(base: string, repeat: number) {
  const random = seeded(7);
  const texture = draw(512, 512, (ctx) => {
    ctx.fillStyle = base;
    ctx.fillRect(0, 0, 512, 512);
    for (let i = 0; i < 4000; i++) {
      ctx.fillStyle = random() > 0.5 ? "rgba(255,255,255,0.03)" : "rgba(0,0,0,0.04)";
      ctx.fillRect(random() * 512, random() * 512, 2 + random() * 6, 2 + random() * 6);
    }
  });
  return tiled(texture, repeat, 2);
}

function fit(ctx: CanvasRenderingContext2D, text: string, width: number) {
  if (ctx.measureText(text).width <= width) return text;
  let end = text.length;
  while (end > 0 && ctx.measureText(`${text.slice(0, end)}…`).width > width) end--;
  return `${text.slice(0, end).trimEnd()}…`;
}

export function placardTexture(title: string, byline: string) {
  return draw(512, 256, (ctx) => {
    ctx.fillStyle = "#f5efe4";
    ctx.fillRect(0, 0, 512, 256);
    ctx.fillStyle = "#2a211a";
    ctx.font = "600 38px Fraunces, Georgia, serif";
    ctx.fillText(fit(ctx, title, 450), 32, 80);
    ctx.fillStyle = "#6b5a4a";
    ctx.font = "500 26px Inter, sans-serif";
    ctx.fillText(fit(ctx, byline, 450), 32, 130);
    ctx.fillStyle = "#b5672f";
    ctx.fillRect(32, 170, 60, 4);
  });
}

export function missingImageTexture(title: string, color: string) {
  return draw(768, 600, (ctx) => {
    ctx.fillStyle = color;
    ctx.fillRect(0, 0, 768, 600);
    ctx.fillStyle = "rgba(255,255,255,0.85)";
    ctx.font = "600 44px Fraunces, Georgia, serif";
    ctx.textAlign = "center";
    ctx.fillText(fit(ctx, title, 680), 384, 310);
  });
}

export function signTexture(heading: string, caption: string) {
  return draw(1024, 448, (ctx) => {
    ctx.fillStyle = "#1d1a17";
    ctx.fillRect(0, 0, 1024, 448);
    ctx.textAlign = "center";
    ctx.fillStyle = "#e9b384";
    ctx.font = "600 80px Fraunces, Georgia, serif";
    ctx.fillText(fit(ctx, heading, 940), 512, 230);
    ctx.fillStyle = "#a89a8a";
    ctx.font = "500 32px Inter, sans-serif";
    ctx.fillText(fit(ctx, caption, 940), 512, 320);
  });
}

export function glowTexture(inner: string, outer: string) {
  return draw(256, 256, (ctx) => {
    const gradient = ctx.createRadialGradient(128, 128, 0, 128, 128, 128);
    gradient.addColorStop(0, inner);
    gradient.addColorStop(1, outer);
    ctx.fillStyle = gradient;
    ctx.fillRect(0, 0, 256, 256);
  });
}
