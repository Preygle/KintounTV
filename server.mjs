// Production server: serves the built SPA from dist/ and proxies /api/* to the Anivexa API (upstream.mjs).
import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { UPSTREAM_BASE, UPSTREAM_HEADERS } from "./upstream.mjs";
import { handleStream } from "./stream.mjs";

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), "dist");
const port = Number(process.env.PORT) || 4173;

const MIME = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".ico": "image/x-icon",
  ".json": "application/json",
  ".webmanifest": "application/manifest+json",
};

async function proxy(req, res, url) {
  // /api/foo -> UPSTREAM_BASE/foo
  const upstreamPath = url.pathname.replace(/^\/api\/?/, "") + url.search;
  try {
    const headers = { ...UPSTREAM_HEADERS };
    if (req.headers.accept) headers.Accept = req.headers.accept;
    const upstream = await fetch(UPSTREAM_BASE + upstreamPath, { method: "GET", headers });
    const cacheControl = upstreamPath.startsWith("watch/") || upstreamPath.startsWith("stream/")
      ? "no-store"
      : "public, max-age=60";
    res.writeHead(upstream.status, {
      "Content-Type": upstream.headers.get("content-type") ?? "application/json",
      "Cache-Control": cacheControl,
    });
    res.end(Buffer.from(await upstream.arrayBuffer()));
  } catch (err) {
    res.writeHead(502, { "Content-Type": "application/json" }).end(JSON.stringify({ error: String(err) }));
  }
}

function serveStatic(res, url) {
  const requested = path.normalize(path.join(root, decodeURIComponent(url.pathname)));
  const file =
    requested.startsWith(root) && fs.existsSync(requested) && fs.statSync(requested).isFile()
      ? requested
      : path.join(root, "index.html");
  const ext = path.extname(file);
  res.writeHead(200, {
    "Content-Type": MIME[ext] ?? "application/octet-stream",
    "Cache-Control": file.includes(`${path.sep}assets${path.sep}`) ? "public, max-age=31536000, immutable" : "no-cache",
  });
  fs.createReadStream(file).pipe(res);
}

http
  .createServer(async (req, res) => {
    const url = new URL(req.url, "http://localhost");
    if (url.pathname.startsWith("/api/")) proxy(req, res, url);
    else if (!(await handleStream(req, res))) serveStatic(res, url);
  })
  .listen(port, () => console.log(`KintounTV on http://localhost:${port}`));
