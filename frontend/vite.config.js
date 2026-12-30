import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import process from "node:process";

const projectDirectory = dirname(fileURLToPath(import.meta.url));
const isGithubPages = process.env.GITHUB_PAGES === "true";

export default defineConfig(({ command }) => ({
  plugins: [react()],
  base: command === "build" && !isGithubPages ? "/static/chat/build/" : "./",
  server: {
    host: "127.0.0.1",
    port: 5173,
    strictPort: true,
    fs: { allow: [resolve(projectDirectory, "..")] },
    proxy: {
      "/api": { target: "http://127.0.0.1:8000", changeOrigin: true },
      "/ws": { target: "ws://127.0.0.1:8000", changeOrigin: true, ws: true },
      "/admin": { target: "http://127.0.0.1:8000", changeOrigin: true },
      "/login": { target: "http://127.0.0.1:8000", changeOrigin: true },
      "/logout": { target: "http://127.0.0.1:8000", changeOrigin: true },
      "/media": { target: "http://127.0.0.1:8000", changeOrigin: true },
      "/signup": { target: "http://127.0.0.1:8000", changeOrigin: true },
      "/static": { target: "http://127.0.0.1:8000", changeOrigin: true },
    },
  },
  build: {
    outDir: isGithubPages
      ? resolve(projectDirectory, "dist")
      : resolve(projectDirectory, "../Backend/static/chat/build"),
    emptyOutDir: true,
    rollupOptions: {
      input: resolve(projectDirectory, isGithubPages ? "index.html" : "src/main.jsx"),
      output: {
        entryFileNames: isGithubPages ? "app-[hash].js" : "app.js",
        chunkFileNames: "chunk-[hash].js",
        assetFileNames: isGithubPages ? "assets/[name]-[hash][extname]" : "[name][extname]",
      },
    },
  },
}));
