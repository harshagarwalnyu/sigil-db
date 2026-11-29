import { fileURLToPath } from "node:url";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

export default defineConfig({
  root: fileURLToPath(new URL(".", import.meta.url)),
  plugins: [react()],
  build: { outDir: "dist", emptyOutDir: true },
  // In development the API runs on :3000; Vite forwards /api calls to it.
  server: { proxy: { "/api": "http://localhost:3000" } },
});
