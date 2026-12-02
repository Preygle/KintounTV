package app.kintountv.player;

import android.content.res.AssetManager;
import android.net.Uri;
import android.webkit.WebResourceResponse;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.ByteArrayInputStream;
import java.io.IOException;
import java.io.InputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.util.HashMap;
import java.util.LinkedHashMap;
import java.util.Locale;
import java.util.Map;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

/**
 * Serves the in-app origin: bundled site files, the Anivexa playback proxy (/api — episode lists
 * and watch links only; catalog comes from AniList's GraphQL API client-side, see src/api.ts),
 * the HLS relay (/hls) and downloads (/downloads, see {@link Downloads}). Android counterpart of
 * the desktop exe's Go server (desktop/api.go, desktop/stream.go, desktop/downloads.go) — keep
 * the behaviour, and the curated provider list, in sync with both.
 */
final class LocalServer implements Downloads.Resolver {
    // There is no hosted public Anivexa instance (self-hosted only, see .env.example) — point
    // this at your own deployment before shipping; defaults to the same address the desktop app
    // and dev server fall back to.
    private static final String ANIVEXA_API_BASE = "http://localhost:4000/";
    static final String BROWSER_UA = "Mozilla/5.0 (Linux; Android 14) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0 Mobile Safari/537.36";
    static final Pattern ID = Pattern.compile("^[A-Za-z0-9_./-]{1,128}$");
    private static final Pattern URI_ATTR = Pattern.compile("URI=\"([^\"]+)\"");
    private static final long API_TTL = 3 * 60_000;

    // Same curated providers as src/api.ts's watchApi (PROVIDER_LABELS) — keep both in sync.
    private static final Map<String, String> PROVIDER_LABELS = new LinkedHashMap<>();
    static {
        PROVIDER_LABELS.put("reanime", "ReAnime");
        PROVIDER_LABELS.put("aniwaves", "AniWaves");
        PROVIDER_LABELS.put("kaa", "KickAssAnime");
        PROVIDER_LABELS.put("anipm", "Ani.pm");
        PROVIDER_LABELS.put("anikoto", "AniKoto");
        PROVIDER_LABELS.put("animegg", "AnimeGG");
    }

    private final AssetManager assets;
    private final Downloads downloads;
    private final Updater updater;
    private final Map<String, Cached> cache = new LinkedHashMap<String, Cached>(64, 0.75f, true) {
        @Override
        protected boolean removeEldestEntry(Map.Entry<String, Cached> eldest) {
            return size() > 256;
        }
    };

    LocalServer(AssetManager assets, Downloads downloads, Updater updater) {
        this.assets = assets;
        this.downloads = downloads;
        this.updater = updater;
        downloads.setResolver(this);
    }

    WebResourceResponse handle(String method, Uri url, Map<String, String> headers) {
        String path = url.getPath() == null ? "/" : url.getPath();
        try {
            if (path.startsWith("/api/")) return api(method, path.substring(5), url);
            if (path.equals("/hls")) return hls(url.getQueryParameter("u"), url.getQueryParameter("ref"), headers);
            if (path.startsWith("/downloads/")) return downloads.handle(path, url, headers);
            if (path.equals("/skips/introdb")) return introDB(url);
            if (path.startsWith("/update/")) return updater.handle(path, url);
            return asset(path);
        } catch (HttpError e) {
            return json(e.status, error(e.getMessage()));
        } catch (Exception e) {
            return json(502, error(e.getMessage() == null ? e.toString() : e.getMessage()));
        }
    }

    // ---- bundled site ---------------------------------------------------------------------------
    private WebResourceResponse asset(String path) throws IOException {
        String name = path.equals("/") ? "index.html" : path.substring(1);
        if (name.contains("..")) name = "index.html";
        InputStream in;
        try {
            in = assets.open("web/" + name);
        } catch (IOException notFound) {
            name = "index.html"; // SPA route
            in = assets.open("web/index.html");
        }
        Map<String, String> h = new HashMap<>();
        h.put("Cache-Control", name.startsWith("assets/") ? "public, max-age=31536000, immutable" : "no-cache");
        return new WebResourceResponse(mime(name), name.endsWith(".html") || name.endsWith(".js") || name.endsWith(".css") ? "utf-8" : null, 200, "OK", h, in);
    }

    private static String mime(String name) {
        String n = name.toLowerCase(Locale.ROOT);
        if (n.endsWith(".html")) return "text/html";
        if (n.endsWith(".js")) return "text/javascript";
        if (n.endsWith(".css")) return "text/css";
        if (n.endsWith(".svg")) return "image/svg+xml";
        if (n.endsWith(".json") || n.endsWith(".webmanifest")) return "application/json";
        return "application/octet-stream";
    }

    // ---- Anivexa proxy (episode lists and watch links; see src/api.ts) --------------------------
    private WebResourceResponse api(String method, String endpoint, Uri url) throws Exception {
        if (!"GET".equals(method)) throw new HttpError(405, "method not allowed");
        String query = url.getEncodedQuery();
        String target = ANIVEXA_API_BASE + endpoint + (query == null ? "" : "?" + query);
        Cached c;
        synchronized (cache) {
            c = cache.get(target);
        }
        if (c != null && System.currentTimeMillis() - c.at < API_TTL) return bytes(200, c.type, c.body);
        Map<String, String> h = new HashMap<>();
        h.put("Accept", "application/json");
        HttpURLConnection conn = Net.open("GET", target, h, null);
        try {
            byte[] data = Net.readAll(conn);
            int status = conn.getResponseCode();
            String type = conn.getContentType() == null ? "application/json" : conn.getContentType();
            if (status == 200) {
                synchronized (cache) {
                    cache.put(target, new Cached(data, type));
                }
            }
            return bytes(status, type, data);
        } finally {
            conn.disconnect();
        }
    }

    // ---- Downloads.Resolver: same curated-provider lookup as watchApi.servers()/source() --------
    @Override
    public String servers(String postId, String episodeId) throws Exception {
        checkId(postId, "id");
        int num;
        try {
            num = Integer.parseInt(episodeId);
        } catch (NumberFormatException e) {
            throw new HttpError(400, "invalid episode");
        }
        JSONObject payload = fetchEpisodes(postId);
        JSONArray list = new JSONArray();
        for (Map.Entry<String, String> provider : PROVIDER_LABELS.entrySet()) {
            JSONObject data = payload.optJSONObject(provider.getKey());
            JSONObject episodes = data == null ? null : data.optJSONObject("episodes");
            if (episodes == null) continue;
            for (String audio : new String[]{"sub", "dub"}) {
                JSONArray eps = episodes.optJSONArray(audio);
                if (eps == null) continue;
                for (int i = 0; i < eps.length(); i++) {
                    JSONObject ep = eps.optJSONObject(i);
                    if (ep == null || ep.optInt("number", Integer.MIN_VALUE) != num) continue;
                    String id = ep.optString("id");
                    if (id.isEmpty()) continue;
                    String label = provider.getValue() + (audio.equals("dub") ? " (Dub)" : " (Sub)");
                    list.put(new JSONObject().put("id", id).put("lang", audio).put("name", label));
                }
            }
        }
        return new JSONObject().put("list", list).toString();
    }

    @Override
    public String[] link(String postId, String serverId) throws Exception {
        if (!ID.matcher(serverId).matches()) throw new HttpError(400, "invalid server");
        String target = ANIVEXA_API_BASE + serverId;
        Map<String, String> h = new HashMap<>();
        h.put("Accept", "application/json");
        HttpURLConnection c = Net.open("GET", target, h, null);
        try {
            if (c.getResponseCode() != 200) throw new HttpError(502, "could not load source: HTTP " + c.getResponseCode());
            JSONObject watch = new JSONObject(Net.readString(c));
            JSONArray streams = watch.optJSONArray("streams");
            if (streams == null || streams.length() == 0) throw new HttpError(502, "no source for that server");
            JSONObject pick = streams.getJSONObject(0);
            for (int i = 0; i < streams.length(); i++) {
                JSONObject s = streams.getJSONObject(i);
                if (s.optBoolean("isActive")) {
                    pick = s;
                    break;
                }
            }
            String link = pick.optString("url");
            if (link.isEmpty()) throw new HttpError(502, "no source for that server");
            return new String[]{link, pick.optString("referer")};
        } finally {
            c.disconnect();
        }
    }

    private JSONObject fetchEpisodes(String postId) throws Exception {
        StringBuilder providers = new StringBuilder();
        for (String p : PROVIDER_LABELS.keySet()) providers.append(p).append('/');
        String target = ANIVEXA_API_BASE + "episodes/" + providers + Uri.encode(postId) + "?map=false";
        Map<String, String> h = new HashMap<>();
        h.put("Accept", "application/json");
        HttpURLConnection c = Net.open("GET", target, h, null);
        try {
            if (c.getResponseCode() != 200) throw new HttpError(502, "could not load episodes: HTTP " + c.getResponseCode());
            return new JSONObject(Net.readString(c));
        } finally {
            c.disconnect();
        }
    }

    private static void checkId(String value, String field) throws HttpError {
        if (value == null || !ID.matcher(value).matches()) throw new HttpError(400, "invalid " + field);
    }

    // ---- skip times -------------------------------------------------------------------------------
    /** IntroDB skip times (src/skips.ts): its API only allows its own site cross-origin. */
    private WebResourceResponse introDB(Uri url) throws Exception {
        String target = "https://api.introdb.app/segments?imdb_id=" + Uri.encode(nonNull(url.getQueryParameter("imdb_id")))
                + "&season=" + Uri.encode(nonNull(url.getQueryParameter("season")))
                + "&episode=" + Uri.encode(nonNull(url.getQueryParameter("episode")));
        Map<String, String> h = new HashMap<>();
        h.put("Accept", "application/json");
        HttpURLConnection c = Net.open("GET", target, h, null);
        try {
            byte[] data = Net.readAll(c);
            return bytes(c.getResponseCode() == 200 ? 200 : 404, "application/json", data);
        } finally {
            c.disconnect();
        }
    }

    private static String nonNull(String s) {
        return s == null ? "" : s;
    }

    // ---- HLS relay ------------------------------------------------------------------------------
    private static String relayPath(String target, String referer) {
        String q = "u=" + Uri.encode(target);
        if (referer != null && !referer.isEmpty()) q += "&ref=" + Uri.encode(referer);
        return "/hls?" + q;
    }

    private WebResourceResponse hls(String target, String referer, Map<String, String> requestHeaders) throws Exception {
        if (target == null || !target.startsWith("https://")) throw new HttpError(400, "bad url");
        // Anivexa reports each stream's real required Referer (e.g. the embed site, not the CDN
        // host itself); fall back to the target's own origin when none was given.
        String effectiveReferer = referer != null && !referer.isEmpty() ? referer : originOf(target);
        Map<String, String> h = new HashMap<>();
        h.put("User-Agent", BROWSER_UA);
        h.put("Referer", effectiveReferer);
        String range = requestHeaders == null ? null : requestHeaders.get("Range");
        if (range != null) h.put("Range", range);
        HttpURLConnection c = Net.open("GET", target, h, null);
        String type = c.getContentType() == null ? "" : c.getContentType().toLowerCase(Locale.ROOT);
        String lowerPath = new URL(target).getPath().toLowerCase(Locale.ROOT);
        boolean playlist = lowerPath.endsWith(".m3u8") || type.contains("mpegurl");
        int status = c.getResponseCode();
        if (!playlist) {
            // Segments arrive disguised but are plain MPEG-TS; handed to the WebView and read
            // lazily, so playback starts immediately.
            Map<String, String> out = new HashMap<>();
            if (c.getHeaderField("Content-Length") != null) out.put("Content-Length", c.getHeaderField("Content-Length"));
            if (c.getHeaderField("Content-Range") != null) out.put("Content-Range", c.getHeaderField("Content-Range"));
            InputStream body = status >= 400 ? c.getErrorStream() : c.getInputStream();
            if (body == null) body = new ByteArrayInputStream(new byte[0]);
            return new WebResourceResponse(type.startsWith("video/") ? type : "video/mp2t", null, status, reason(status), out, body);
        }
        try {
            if (status != 200) throw new HttpError(502, "playlist unavailable");
            URL base = new URL(target);
            StringBuilder sb = new StringBuilder();
            for (String line : Net.readString(c).split("\n", -1)) {
                String l = line.endsWith("\r") ? line.substring(0, line.length() - 1) : line;
                if (l.isEmpty()) {
                    sb.append('\n');
                    continue;
                }
                if (l.startsWith("#")) {
                    Matcher m = URI_ATTR.matcher(l);
                    StringBuffer rewritten = new StringBuffer();
                    while (m.find()) {
                        m.appendReplacement(rewritten, Matcher.quoteReplacement("URI=\"" + relayPath(new URL(base, m.group(1)).toString(), effectiveReferer) + "\""));
                    }
                    m.appendTail(rewritten);
                    sb.append(rewritten).append('\n');
                } else {
                    sb.append(relayPath(new URL(base, l.trim()).toString(), effectiveReferer)).append('\n');
                }
            }
            Map<String, String> out = new HashMap<>();
            out.put("Cache-Control", "no-store");
            return new WebResourceResponse("application/vnd.apple.mpegurl", "utf-8", 200, "OK", out, new ByteArrayInputStream(sb.toString().getBytes(StandardCharsets.UTF_8)));
        } finally {
            c.disconnect();
        }
    }

    private static String originOf(String target) throws IOException {
        URL u = new URL(target);
        return u.getProtocol() + "://" + u.getHost() + (u.getPort() > 0 ? ":" + u.getPort() : "") + "/";
    }

    // ---- responses ---------------------------------------------------------------------------------
    private static final class HttpError extends Exception {
        final int status;

        HttpError(int status, String message) {
            super(message);
            this.status = status;
        }
    }

    static String error(String message) {
        try {
            return new JSONObject().put("error", message).toString();
        } catch (Exception e) {
            return "{\"error\":\"error\"}";
        }
    }

    static String reason(int status) {
        switch (status) {
            case 200:
                return "OK";
            case 206:
                return "Partial Content";
            case 400:
                return "Bad Request";
            case 403:
                return "Forbidden";
            case 404:
                return "Not Found";
            default:
                return status >= 500 ? "Bad Gateway" : "Status";
        }
    }

    static WebResourceResponse bytes(int status, String type, byte[] body) {
        Map<String, String> h = new HashMap<>();
        h.put("Cache-Control", "no-store");
        String mime = type.contains(";") ? type.substring(0, type.indexOf(';')).trim() : type;
        return new WebResourceResponse(mime, "utf-8", status, reason(status), h, new ByteArrayInputStream(body));
    }

    static WebResourceResponse json(int status, String body) {
        return bytes(status, "application/json", body.getBytes(StandardCharsets.UTF_8));
    }

    private static final class Cached {
        final byte[] body;
        final String type;
        final long at = System.currentTimeMillis();

        Cached(byte[] body, String type) {
            this.body = body;
            this.type = type;
        }
    }
}
