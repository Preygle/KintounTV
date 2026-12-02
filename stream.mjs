// HLS relay for /hls (rewrites playlist URIs; video CDNs often send no CORS headers)
// and IntroDB skip proxy for /skips/introdb.
const BROWSER_UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0 Safari/537.36";
const INTRODB = "https://api.introdb.app/segments";
const FLIX_IMAGE_XOR_KEY = Uint8Array.from([157, 42, 241, 71, 179, 142, 92, 112, 166, 25, 228, 59, 216, 98, 15, 197]);

function unwrapImageSegment(body) {
  let offset = 0;
  if (body.length > 12 && body.subarray(0, 4).toString("ascii") === "RIFF" && body.subarray(8, 12).toString("ascii") === "WEBP") offset = 12;
  else if (body.length > 8 && body.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) offset = 8;
  if (!offset) return null;
  const media = Buffer.from(body.subarray(offset));
  if (media[0] !== 0x47) {
    for (let i = 0; i < media.length; i++) media[i] ^= FLIX_IMAGE_XOR_KEY[i % FLIX_IMAGE_XOR_KEY.length];
  }
  return media;
}

async function fetchRetry(url, init) {
  try {
    return await fetch(url, init);
  } catch {
    return fetch(url, init);
  }
}

const relayPath = (url, referer, playlistKey) => {
  const params = new URLSearchParams({ u: url });
  if (referer) params.set("ref", referer);
  if (playlistKey) params.set("pk", playlistKey);
  return `/hls?${params}`;
};

function decodePlaylist(body, playlistKey) {
  const text = body.toString("utf8").trim();
  if (!playlistKey || text.startsWith("#EXTM3U")) return body;
  const key = Buffer.from(playlistKey, "base64");
  const payload = Buffer.from(text, "base64");
  if (!key.length || !payload.length) throw new Error("invalid encoded playlist");
  for (let i = 0; i < payload.length; i++) payload[i] ^= key[i % key.length];
  if (!payload.toString("utf8").trim().startsWith("#EXTM3U")) throw new Error("playlist key did not decode an HLS manifest");
  return payload;
}

async function relay(req, res, target, referer, playlistKey) {
  let url;
  try {
    url = new URL(target ?? "");
    if (url.protocol !== "https:" && url.protocol !== "http:") throw new Error();
  } catch {
    res.writeHead(400).end("bad url");
    return;
  }
  // Anivexa reports each stream's real required Referer (e.g. the embed site, not the CDN
  // host itself); fall back to the target's own origin when none was given.
  const headers = { "User-Agent": BROWSER_UA, Referer: referer || url.origin + "/" };
  if (req.headers.range) headers.Range = req.headers.range;
  const upstream = await fetchRetry(url, { headers });
  const type = upstream.headers.get("content-type") ?? "";
  const isPlaylist = url.pathname.toLowerCase().includes(".m3u8") || type.toLowerCase().includes("mpegurl");
  if (!isPlaylist) {
    if (/^image\/(webp|png)/i.test(type) || /\.(webp|png)(?:$|[?#])/i.test(url.pathname)) {
      const body = Buffer.from(await upstream.arrayBuffer());
      const media = unwrapImageSegment(body);
      if (media) {
        res.writeHead(200, { "Content-Type": "video/mp2t", "Content-Length": media.length, "Cache-Control": "private, max-age=3600" });
        res.end(media);
      } else {
        res.writeHead(upstream.status, { "Content-Type": "video/mp2t", "Content-Length": body.length, "Cache-Control": "private, max-age=3600" });
        res.end(body);
      }
      return;
    }
    const out = { "Content-Type": type.startsWith("video/") || type.includes("mpegurl") ? type : "video/mp2t", "Cache-Control": "private, max-age=3600" };
    for (const h of ["content-length", "content-range", "accept-ranges"]) if (upstream.headers.get(h)) out[h] = upstream.headers.get(h);
    res.writeHead(upstream.status, out);
    for await (const chunk of upstream.body) res.write(chunk);
    res.end();
    return;
  }
  if (!upstream.ok) {
    res.writeHead(502).end("playlist unavailable");
    return;
  }
  // Carry the same referer forward for every rewritten segment/key/variant URI.
  const resolve = (ref) => relayPath(new URL(ref.trim(), url).href, referer, playlistKey);
  const body = Buffer.from(await upstream.arrayBuffer());
  const text = decodePlaylist(body, playlistKey).toString("utf8")
    .split("\n")
    .map((line) => {
      if (!line.trim()) return line;
      if (line.startsWith("#")) return line.replace(/URI="([^"]+)"/g, (_, ref) => `URI="${resolve(ref)}"`);
      return resolve(line);
    })
    .join("\n");
  res.writeHead(200, { "Content-Type": "application/vnd.apple.mpegurl", "Cache-Control": "no-store" });
  res.end(text);
}

// Returns true when the request was handled.
export async function handleStream(req, res) {
  const url = new URL(req.url, "http://localhost");
  if (url.pathname !== "/hls" && url.pathname !== "/skips/introdb") return false;
  const site = req.headers["sec-fetch-site"];
  if (site && site !== "same-origin" && site !== "none") {
    res.writeHead(403).end("forbidden");
    return true;
  }
  try {
    if (url.pathname === "/hls") {
      await relay(req, res, url.searchParams.get("u"), url.searchParams.get("ref"), url.searchParams.get("pk"));
    } else {
      const q = new URLSearchParams(["imdb_id", "season", "episode"].map((k) => [k, url.searchParams.get(k) ?? ""]));
      const upstream = await fetchRetry(new URL(`${INTRODB}?${q}`), { headers: { Accept: "application/json" } });
      res.writeHead(upstream.status, { "Content-Type": "application/json", "Cache-Control": "private, max-age=3600" });
      res.end(Buffer.from(await upstream.arrayBuffer()));
    }
  } catch (err) {
    if (!res.headersSent) res.writeHead(err.status ?? 502, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ error: err.message }));
  }
  return true;
}
