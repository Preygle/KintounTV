import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import { CATALOG_API_BASE, CATALOG_HEADERS, PLAYBACK_API_BASE, PLAYBACK_HEADERS } from "./upstream.mjs";
import { handleStream } from "./stream.mjs";
import pkg from "./package.json";

const catalog = new URL(CATALOG_API_BASE);
const playback = new URL(PLAYBACK_API_BASE);

function rewriteApiPath(path: string, prefix: string, base: URL): string {
  const request = new URL(path, "http://localhost");
  return `${base.pathname.replace(/\/+$/, "")}${request.pathname.slice(prefix.length)}${request.search}`;
}

export default defineConfig({
  define: { __APP_VERSION__: JSON.stringify(pkg.version) },
  plugins: [
    react(),
    {
      name: "kintoun-stream",
      configureServer(server) {
        server.middlewares.use((req, res, next) => {
          handleStream(req, res).then((handled) => handled || next(), next);
        });
      },
    },
  ],
  server: {
    proxy: {
      "/api": {
        target: catalog.origin,
        changeOrigin: true,
        headers: CATALOG_HEADERS,
        rewrite: (path) => rewriteApiPath(path, "/api", catalog),
      },
      "/playback-api": {
        target: playback.origin,
        changeOrigin: true,
        headers: PLAYBACK_HEADERS,
        rewrite: (path) => rewriteApiPath(path, "/playback-api", playback),
      },
      "/skips/aniskip": {
        target: "https://api.aniskip.com",
        changeOrigin: true,
        rewrite: (path) => path.replace("/skips/aniskip", "/v2/skip-times"),
      },
      "/skips/theintrodb": {
        target: "https://api.theintrodb.org",
        changeOrigin: true,
        rewrite: (path) => path.replace("/skips/theintrodb", "/v4/media"),
      },
    },
  },
});
