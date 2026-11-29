import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import react from "@vitejs/plugin-react";
import { defineConfig, type Plugin } from "vite";

const root = dirname(fileURLToPath(import.meta.url));
const vad = join(root, "../../node_modules/@ricky0123/vad-web/dist");
const ort = join(root, "../../node_modules/@ricky0123/vad-web/node_modules/onnxruntime-web/dist");

const VAD_ASSETS: Record<string, string> = {
  "vad.worklet.bundle.min.js": join(vad, "vad.worklet.bundle.min.js"),
  "silero_vad_v5.onnx": join(vad, "silero_vad_v5.onnx"),
  "ort-wasm-simd-threaded.mjs": join(ort, "ort-wasm-simd-threaded.mjs"),
  "ort-wasm-simd-threaded.wasm": join(ort, "ort-wasm-simd-threaded.wasm"),
  "ort-wasm-simd-threaded.jsep.mjs": join(ort, "ort-wasm-simd-threaded.jsep.mjs"),
  "ort-wasm-simd-threaded.jsep.wasm": join(ort, "ort-wasm-simd-threaded.jsep.wasm"),
};

const TYPES: Record<string, string> = {
  js: "text/javascript",
  mjs: "text/javascript",
  wasm: "application/wasm",
  onnx: "application/octet-stream",
};

function voiceDetectorAssets(): Plugin {
  return {
    name: "voice-detector-assets",
    configureServer(server) {
      server.middlewares.use((request, response, next) => {
        const name = request.url?.match(/^\/vad\/([^?]+)/)?.[1];
        const file = name ? VAD_ASSETS[name] : undefined;
        if (!name || !file) return next();
        response.setHeader("content-type", TYPES[name.split(".").pop() ?? ""] ?? "");
        response.end(readFileSync(file));
      });
    },
    generateBundle() {
      for (const [name, file] of Object.entries(VAD_ASSETS)) {
        this.emitFile({ type: "asset", fileName: `vad/${name}`, source: readFileSync(file) });
      }
    },
  };
}

export default defineConfig({
  plugins: [react(), voiceDetectorAssets()],
  build: { chunkSizeWarningLimit: 1200 },
  server: {
    port: 5190,
    strictPort: true,
    proxy: {
      "/api": { target: "http://localhost:4300", ws: true },
      "/world": { target: "http://localhost:4400", ws: true },
    },
  },
});
