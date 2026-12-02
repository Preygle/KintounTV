// HLS relay for /hls (rewrites playlist URIs; video CDNs often send no CORS headers)
// and IntroDB skip proxy for /skips/introdb.
const BROWSER_UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0 Safari/537.36";
const INTRODB = "https://api.introdb.app/segments";

async function fetchRetry(url, init) {
  try {
    return await fetch(url, init);
  } catch {
    return fetch(url, init);
  }
}

const relayPath = (url, referer) => `/hls?${new URLSearchParams(referer ? { u: url, ref: referer } : { u: url })}`;

async function relay(req, res, target, referer) {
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
  const resolve = (ref) => relayPath(new URL(ref.trim(), url).href, referer);
  const text = (await upstream.text())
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
      await relay(req, res, url.searchParams.get("u"), url.searchParams.get("ref"));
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
