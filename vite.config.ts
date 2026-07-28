import path from "node:path";
import { fileURLToPath } from "node:url";
import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import wasm from "vite-plugin-wasm";
import topLevelAwait from "vite-plugin-top-level-await";

const __dirname = path.dirname(fileURLToPath(import.meta.url));

/**
 * The Miden client ships a multithreaded WASM build that needs SharedArrayBuffer,
 * and SharedArrayBuffer only exists in a cross-origin-isolated page. Without
 * these headers the worker never comes up and every client call hangs forever
 * with no error, which looks exactly like a network problem and is not one.
 *
 * Whatever hosts the production build has to send these too.
 */
const crossOriginIsolation = {
  "Cross-Origin-Opener-Policy": "same-origin",
  "Cross-Origin-Embedder-Policy": "require-corp",
};

export default defineConfig({
  server: { headers: crossOriginIsolation },
  preview: { headers: crossOriginIsolation },
  resolve: {
    alias: {
      "@": path.resolve(__dirname, "./src"),
    },
  },
  plugins: [react(), wasm(), topLevelAwait()],
  worker: {
    plugins: () => [wasm(), topLevelAwait()],
    format: "es",
  },
  optimizeDeps: {
    exclude: ["@miden-sdk/miden-sdk"],
  },
  build: {
    target: "esnext",
  },
});
