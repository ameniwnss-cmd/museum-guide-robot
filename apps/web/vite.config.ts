import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

export default defineConfig({
  plugins: [react()],
  server: {
    port: 5190,
    strictPort: true,
    proxy: {
      "/api": { target: "http://localhost:4300", ws: true },
      "/world": { target: "http://localhost:4400", ws: true },
    },
  },
});
