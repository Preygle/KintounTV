// Catalog operations remain on the original AniLab API. Playback is served separately by the
// self-hosted Anivexa API, whose origin can be supplied by ANIVEXA_API_BASE.
export const CATALOG_API_BASE = (process.env.ANILAB_API_BASE || "https://anilab2.amdapi.click/api/").replace(/\/?$/, "/");
export const PLAYBACK_API_BASE = (process.env.ANIVEXA_API_BASE || "http://localhost:4000/").replace(/\/?$/, "/");

export const CATALOG_HEADERS = {
  Accept: "application/json",
  "Content-Type": "application/json",
  "os-version": "34",
  "app-id": "com.xo.anilab",
  "app-version": "105",
  "os-id": "",
};

export const PLAYBACK_HEADERS = { Accept: "application/json" };

export const CATALOG_ENDPOINTS = new Set(["home", "config", "categories", "category", "latest", "post", "search", "list"]);

// The upstream catalog requires POST /list, while the app's same-origin clients send GET so the
// Android WebView can intercept and proxy the request.
export function listAsPost(searchParams) {
  const ids = (searchParams.get("ids") ?? "")
    .split(",")
    .map(Number)
    .filter((n) => Number.isInteger(n) && n > 0);
  return {
    search: `?page=${encodeURIComponent(searchParams.get("page") ?? "1")}`,
    body: JSON.stringify({ ids }),
  };
}
