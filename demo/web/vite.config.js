import { defineConfig } from "vite";

export default defineConfig({
  base: "./",
  build: { outDir: "../dist", emptyOutDir: true, target: "es2022", chunkSizeWarningLimit: 2000 },
  // The page also reads the device kit and testnet.json from the repo root.
  server: { host: "localhost", fs: { allow: ["../.."] } },
});
