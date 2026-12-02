package app.kintountv.player;

import android.content.res.AssetManager;
import android.net.Uri;
import android.util.Base64;
import android.webkit.WebResourceResponse;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.ByteArrayInputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.File;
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
 * Serves the in-app origin: bundled site files, the legacy catalog proxy (/api), the Anivexa
 * playback proxy (/playback-api), the HLS relay (/hls) and downloads (/downloads, see
 * {@link Downloads}). Android counterpart of the desktop exe's Go server.
 */
final class LocalServer implements Downloads.Resolver {
    private static final String CATALOG_API_BASE = "https://anilab2.amdapi.click/api/";
    static final String BROWSER_UA = "Mozilla/5.0 (Linux; Android 14) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0 Mobile Safari/537.36";
    static final Pattern ID = Pattern.compile("^[A-Za-z0-9_./-]{1,128}$");
    private static final Pattern URI_ATTR = Pattern.compile("URI=\"([^\"]+)\"");
    private static final byte[] FLIX_IMAGE_XOR_KEY = new byte[]{(byte) 157, 42, (byte) 241, 71, (byte) 179, (byte) 142, 92, 112, (byte) 166, 25, (byte) 228, 59, (byte) 216, 98, 15, (byte) 197};
    private static final long API_TTL = 3 * 60_000;

    // Keep provider names and ranks in sync with src/api.ts's playback table.
    private static final Map<String, String> PROVIDER_LABELS = new LinkedHashMap<>();
    private static final String[] SUB_PROVIDER_RANKING = new String[]{
            "mmani", "anipm", "anikoto", "animeheaven", "anihq", "animegg", "reanime", "kaa",
            "animenosub", "aniwaves", "animeonsen", "pahenime", "anizone", "animedunya"
    };
    private static final String[] DUB_PROVIDER_RANKING = new String[]{
            "anipm", "anikoto", "animegg", "reanime", "kaa", "aniwaves", "animenosub", "anihq",
            "animeonsen", "pahenime", "anizone", "animedunya", "animeheaven", "mmani"
    };
    static {
        PROVIDER_LABELS.put("anihq", "AniHQ");
        PROVIDER_LABELS.put("reanime", "Reanime");
        PROVIDER_LABELS.put("anikoto", "AniKoto");
        PROVIDER_LABELS.put("animegg", "AnimeGG");
        PROVIDER_LABELS.put("animenosub", "AnimeNoSub");
        PROVIDER_LABELS.put("anizone", "AniZone");
        PROVIDER_LABELS.put("aniwaves", "AniWaves");
        PROVIDER_LABELS.put("pahenime", "Pahenime");
        PROVIDER_LABELS.put("kaa", "KickAssAnime");
        PROVIDER_LABELS.put("animedunya", "AnimeDunya");
        PROVIDER_LABELS.put("animeonsen", "AnimeOnsen");
        PROVIDER_LABELS.put("anipm", "Ani.pm");
        PROVIDER_LABELS.put("animeheaven", "AnimeHeaven");
        PROVIDER_LABELS.put("mmani", "MMani");
    }

    private final AssetManager assets;
    private final Downloads downloads;
    private final Updater updater;
    private final File anivexaSocket;
    private final Map<String, Cached> cache = new LinkedHashMap<String, Cached>(64, 0.75f, true) {
        @Override
        protected boolean removeEldestEntry(Map.Entry<String, Cached> eldest) {
            return size() > 256;
        }
    };

    LocalServer(AssetManager assets, Downloads downloads, Updater updater, File anivexaSocket) {
        this.assets = assets;
        this.downloads = downloads;
        this.updater = updater;
        this.anivexaSocket = anivexaSocket;
        downloads.setResolver(this);
    }

    WebResourceResponse handle(String method, Uri url, Map<String, String> headers) {
        String path = url.getPath() == null ? "/" : url.getPath();
        try {
            if (path.startsWith("/api/")) return api(method, path.substring(5), url, false);
            if (path.startsWith("/playback-api/")) return api(method, path.substring("/playback-api/".length()), url, true);
            if (path.equals("/hls")) return hls(url.getQueryParameter("u"), url.getQueryParameter("ref"), url.getQueryParameter("pk"), headers);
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

    // ---- Catalog and playback proxies -----------------------------------------------------------
    private WebResourceResponse api(String method, String endpoint, Uri url, boolean playback) throws Exception {
        if (playback) {
            if (!"GET".equals(method) || !(endpoint.startsWith("episodes/") || endpoint.startsWith("watch/") || endpoint.startsWith("stream/"))) {
                throw new HttpError(404, "not found");
            }
        } else if (!(endpoint.equals("home") || endpoint.equals("config") || endpoint.equals("categories") || endpoint.equals("category")
                || endpoint.equals("latest") || endpoint.equals("post") || endpoint.equals("search") || endpoint.equals("list"))) {
            throw new HttpError(404, "not found");
        }

        String query = url.getEncodedQuery();
        String requestPath = "/" + endpoint + (query == null ? "" : "?" + query);
        String target = playback ? "anivexa+unix://" + requestPath : CATALOG_API_BASE + endpoint + (query == null ? "" : "?" + query);
        String upstreamMethod = method;
        byte[] body = null;
        if (!playback && endpoint.equals("list") && "GET".equals(method)) {
            JSONArray ids = new JSONArray();
            String raw = url.getQueryParameter("ids");
            if (raw != null) for (String id : raw.split(",")) {
                try {
                    int value = Integer.parseInt(id.trim());
                    if (value > 0) ids.put(value);
                } catch (NumberFormatException ignored) {}
            }
            String page = url.getQueryParameter("page");
            target = CATALOG_API_BASE + "list?page=" + Uri.encode(page == null ? "1" : page);
            body = new JSONObject().put("ids", ids).toString().getBytes(StandardCharsets.UTF_8);
            upstreamMethod = "POST";
        }
        boolean signedLookup = playback && (endpoint.startsWith("watch/") || endpoint.startsWith("stream/"));
        Cached c;
        synchronized (cache) {
            c = cache.get(target);
        }
        if ("GET".equals(upstreamMethod) && !signedLookup && c != null && System.currentTimeMillis() - c.at < API_TTL) return bytes(200, c.type, c.body);
        Map<String, String> h = new HashMap<>();
        h.put("Accept", "application/json");
        if (!playback) {
            h.put("Content-Type", "application/json");
            h.put("os-version", String.valueOf(android.os.Build.VERSION.SDK_INT));
            h.put("app-id", "com.xo.anilab");
            h.put("app-version", "105");
            h.put("os-id", "");
        }
        if (playback) {
            AnivexaBridge.Response response = AnivexaBridge.request(anivexaSocket, upstreamMethod, requestPath);
            if (response.status == 200 && "GET".equals(upstreamMethod) && !signedLookup) {
                synchronized (cache) {
                    cache.put(target, new Cached(response.body, response.contentType));
                }
            }
            return bytes(response.status, response.contentType, response.body);
        }
        HttpURLConnection conn = Net.open(upstreamMethod, target, h, body);
        try {
            byte[] data = Net.readAll(conn);
            int status = conn.getResponseCode();
            String type = conn.getContentType() == null ? "application/json" : conn.getContentType();
            if (status == 200 && "GET".equals(upstreamMethod) && !signedLookup) {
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
        for (String audio : new String[]{"sub", "dub"}) {
            String[] ranking = audio.equals("sub") ? SUB_PROVIDER_RANKING : DUB_PROVIDER_RANKING;
            int shown = 0;
            for (int rank = 0; rank < ranking.length; rank++) {
                String provider = ranking[rank];
                JSONObject data = payload.optJSONObject(provider);
                JSONObject episodes = data == null ? null : data.optJSONObject("episodes");
                JSONArray eps = episodes == null ? null : episodes.optJSONArray(audio);
                if (eps == null) continue;
                for (int i = 0; i < eps.length(); i++) {
                    JSONObject ep = eps.optJSONObject(i);
                    if (ep == null || ep.optInt("number", Integer.MIN_VALUE) != num) continue;
                    String id = ep.optString("id");
                    if (id.isEmpty()) continue;
                    String label = "#" + (rank + 1) + " " + PROVIDER_LABELS.get(provider) + (audio.equals("dub") ? " (Dub)" : " (Sub)");
                    list.put(new JSONObject().put("id", id).put("lang", audio).put("name", label));
                    shown++;
                    break;
                }
                if (shown == 3) break;
            }
        }
        return new JSONObject().put("list", list).toString();
    }

    @Override
    public String[] link(String postId, String serverId) throws Exception {
        if (!ID.matcher(serverId).matches()) throw new HttpError(400, "invalid server");
        AnivexaBridge.Response response = AnivexaBridge.request(anivexaSocket, "GET", "/" + serverId);
        if (response.status != 200) throw new HttpError(502, "could not load source: HTTP " + response.status);
        JSONObject watch = new JSONObject(new String(response.body, StandardCharsets.UTF_8));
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
    }

    private JSONObject fetchEpisodes(String postId) throws Exception {
        StringBuilder providers = new StringBuilder();
        for (String p : PROVIDER_LABELS.keySet()) providers.append(p).append('/');
        String target = "/episodes/" + providers + Uri.encode(postId) + "?map=false";
        AnivexaBridge.Response response = AnivexaBridge.request(anivexaSocket, "GET", target);
        if (response.status != 200) throw new HttpError(502, "could not load episodes: HTTP " + response.status);
        return new JSONObject(new String(response.body, StandardCharsets.UTF_8));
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
    private static String relayPath(String target, String referer, String playlistKey) {
        String q = "u=" + Uri.encode(target);
        if (referer != null && !referer.isEmpty()) q += "&ref=" + Uri.encode(referer);
        if (playlistKey != null && !playlistKey.isEmpty()) q += "&pk=" + Uri.encode(playlistKey);
        return "/hls?" + q;
    }

    private WebResourceResponse hls(String target, String referer, String playlistKey, Map<String, String> requestHeaders) throws Exception {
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
            boolean imageWrapped = type.startsWith("image/webp") || type.startsWith("image/png") || lowerPath.endsWith(".webp") || lowerPath.endsWith(".png");
            if (imageWrapped) {
                byte[] body = Net.readAll(c);
                byte[] media = unwrapFlixImageSegment(body);
                c.disconnect();
                return bytes(200, "video/mp2t", media);
            }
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
            String manifest = decodePlaylist(Net.readString(c), playlistKey);
            for (String line : manifest.split("\n", -1)) {
                String l = line.endsWith("\r") ? line.substring(0, line.length() - 1) : line;
                if (l.isEmpty()) {
                    sb.append('\n');
                    continue;
                }
                if (l.startsWith("#")) {
                    Matcher m = URI_ATTR.matcher(l);
                    StringBuffer rewritten = new StringBuffer();
                    while (m.find()) {
                        m.appendReplacement(rewritten, Matcher.quoteReplacement("URI=\"" + relayPath(new URL(base, m.group(1)).toString(), effectiveReferer, playlistKey) + "\""));
                    }
                    m.appendTail(rewritten);
                    sb.append(rewritten).append('\n');
                } else {
                    sb.append(relayPath(new URL(base, l.trim()).toString(), effectiveReferer, playlistKey)).append('\n');
                }
            }
            Map<String, String> out = new HashMap<>();
            out.put("Cache-Control", "no-store");
            return new WebResourceResponse("application/vnd.apple.mpegurl", "utf-8", 200, "OK", out, new ByteArrayInputStream(sb.toString().getBytes(StandardCharsets.UTF_8)));
        } finally {
            c.disconnect();
        }
    }

    private static String decodePlaylist(String body, String playlistKey) throws Exception {
        String trimmed = body.trim();
        if (playlistKey == null || playlistKey.isEmpty() || trimmed.startsWith("#EXTM3U")) return body;
        byte[] key = Base64.decode(playlistKey, Base64.DEFAULT);
        byte[] payload = Base64.decode(trimmed, Base64.DEFAULT);
        if (key.length == 0 || payload.length == 0) throw new IOException("invalid encoded playlist");
        for (int i = 0; i < payload.length; i++) payload[i] ^= key[i % key.length];
        String decoded = new String(payload, StandardCharsets.UTF_8).trim();
        if (!decoded.startsWith("#EXTM3U")) throw new IOException("playlist key did not decode an HLS manifest");
        return decoded;
    }

    private static byte[] unwrapFlixImageSegment(byte[] body) {
        int offset = 0;
        if (body.length > 12 && body[0] == 'R' && body[1] == 'I' && body[2] == 'F' && body[3] == 'F'
                && body[8] == 'W' && body[9] == 'E' && body[10] == 'B' && body[11] == 'P') offset = 12;
        else if (body.length > 8 && body[0] == (byte) 0x89 && body[1] == 'P' && body[2] == 'N' && body[3] == 'G'
                && body[4] == 0x0d && body[5] == 0x0a && body[6] == 0x1a && body[7] == 0x0a) offset = 8;
        if (offset == 0) return body;
        byte[] media = java.util.Arrays.copyOfRange(body, offset, body.length);
        if (media.length > 0 && media[0] != 'G') {
            for (int i = 0; i < media.length; i++) media[i] ^= FLIX_IMAGE_XOR_KEY[i % FLIX_IMAGE_XOR_KEY.length];
        }
        return media;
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
