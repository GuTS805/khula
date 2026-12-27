import { fileURLToPath } from "node:url";
import { defineConfig } from "vite";

const page = (name) => fileURLToPath(new URL(name, import.meta.url));

export default defineConfig({
  base: "./",
  build: { outDir: "../dist", emptyOutDir: true, target: "es2022", chunkSizeWarningLimit: 2000, rolldownOptions: { input: ["index.html", "phone.html", "proof.html"].map(page) } },
  // The page also reads the device kit and testnet.json from the repo root.
  server: { host: "localhost", fs: { allow: ["../.."] } },
});
