// Catalog (home, search, categories, post info) comes straight from AniList's public GraphQL
// API (https://docs.anilist.co) — no backend proxy needed, AniList allows cross-origin requests.
// Playback (episode lists and stream links) comes from a self-hosted Anivexa API instance
// (https://github.com/walterwhite-69/Anivexa-API), reached through the /api proxy (vite dev
// proxy or server.mjs / desktop/api.go), which forwards to ANIVEXA_API_BASE.

export interface Post {
  id: string;
  poster: string;
  age: string | null;
}

export interface Featured {
  id: string;
  type: string | null;
  title: string;
  poster: string;
  status: string | null;
  runtime: string | null;
  premiered: string | null;
  rating: string | null;
  age: string | null;
  score: string | number | null;
  genres: string | null;
  share: string | null;
  episodeCount: number | null;
}

export interface Section {
  name: string;
  posts: Post[];
}

export interface Category {
  id: string;
  name: string;
}

export interface Season {
  id: string;
  poster: string;
  title: string;
}

export interface PostDetail extends Featured {
  overview: string | null;
  seasons: Season[] | null;
  related: Post[] | null;
  similar: Post[] | null;
  isDemo: boolean;
}

export interface HomeResponse {
  featured: Featured | null;
  sections: Section[];
}

export interface PostsResponse {
  posts: Post[];
}

export interface Episode {
  id: string;
  name: string;
  number: string;
  filler: boolean;
}

export interface Server {
  id: string;
  lang: string;
  name: string;
}

const CACHE_TTL_MS = 3 * 60 * 1000;
const getCache = new Map<string, { at: number; promise: Promise<unknown> }>();

async function fetchJson<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url, init);
  if (!res.ok) {
    const detail = await res
      .json()
      .then((j: { error?: string; message?: string }) => j.error || j.message)
      .catch(() => null);
    throw new Error(detail ?? `Request failed (${res.status})`);
  }
  return res.json() as Promise<T>;
}

function request<T>(path: string, params: Record<string, string | number> = {}): Promise<T> {
  const query = new URLSearchParams(Object.entries(params).map(([k, v]) => [k, String(v)])).toString();
  const url = `${path}${query ? `?${query}` : ""}`;
  const hit = getCache.get(url);
  if (hit && Date.now() - hit.at < CACHE_TTL_MS) return hit.promise as Promise<T>;
  const promise = fetchJson<T>(url);
  getCache.set(url, { at: Date.now(), promise });
  promise.catch(() => getCache.delete(url));
  return promise;
}

// ── AniList GraphQL ──────────────────────────────────────────────────────────

const ANILIST_URL = "https://graphql.anilist.co";

interface AniTitle {
  romaji?: string | null;
  english?: string | null;
}

interface AniMedia {
  id: number;
  title: AniTitle;
  coverImage?: { large?: string | null } | null;
  description?: string | null;
  averageScore?: number | null;
  status?: string | null;
  format?: string | null;
  episodes?: number | null;
  duration?: number | null;
  season?: string | null;
  seasonYear?: number | null;
  genres?: string[];
  isAdult?: boolean;
  externalLinks?: Array<{ site?: string; url?: string }>;
  relations?: { edges?: Array<{ relationType?: string; node?: AniMedia }> };
  recommendations?: { nodes?: Array<{ mediaRecommendation?: AniMedia | null }> };
}

const MEDIA_FIELDS = `
  id
  title { romaji english }
  coverImage { large }
  averageScore
  status
  format
  episodes
  duration
  season
  seasonYear
  genres
  isAdult
`;

// AniList allows 90 requests/min per IP; cache GraphQL calls the same as REST ones.
const anilistCache = new Map<string, { at: number; promise: Promise<any> }>();
async function anilistQuery<T>(query: string, variables: Record<string, unknown>): Promise<T> {
  const key = JSON.stringify({ query, variables });
  const hit = anilistCache.get(key);
  if (hit && Date.now() - hit.at < CACHE_TTL_MS) return hit.promise as Promise<T>;
  const promise = fetch(ANILIST_URL, {
    method: "POST",
    headers: { "Content-Type": "application/json", Accept: "application/json" },
    body: JSON.stringify({ query, variables }),
  }).then(async (res) => {
    const body = await res.json().catch(() => null);
    if (!res.ok || body?.errors) {
      throw new Error(body?.errors?.[0]?.message ?? `AniList request failed (${res.status})`);
    }
    return body.data as T;
  });
  anilistCache.set(key, { at: Date.now(), promise });
  promise.catch(() => anilistCache.delete(key));
  return promise;
}

const titleOf = (m: AniMedia): string => m.title.english || m.title.romaji || `#${m.id}`;

function toPost(m: AniMedia): Post {
  return { id: String(m.id), poster: m.coverImage?.large || "", age: m.isAdult ? "18+" : null };
}

function formatOf(format?: string | null): string | null {
  if (!format) return null;
  const map: Record<string, string> = { TV: "TV", TV_SHORT: "TV Short", MOVIE: "Movie", SPECIAL: "Special", OVA: "OVA", ONA: "ONA", MUSIC: "Music" };
  return map[format] ?? format;
}

function statusOf(status?: string | null): string | null {
  if (!status) return null;
  const map: Record<string, string> = { FINISHED: "Finished", RELEASING: "Airing", NOT_YET_RELEASED: "Upcoming", CANCELLED: "Cancelled", HIATUS: "Hiatus" };
  return map[status] ?? status;
}

function premieredOf(m: AniMedia): string | null {
  if (!m.season && !m.seasonYear) return null;
  const season = m.season ? m.season[0] + m.season.slice(1).toLowerCase() : "";
  return [season, m.seasonYear].filter(Boolean).join(" ");
}

function toFeatured(m: AniMedia): Featured {
  return {
    id: String(m.id),
    type: formatOf(m.format),
    title: titleOf(m),
    poster: m.coverImage?.large || "",
    status: statusOf(m.status),
    runtime: m.duration ? `${m.duration} min` : null,
    premiered: premieredOf(m),
    rating: null,
    age: m.isAdult ? "18+" : null,
    score: m.averageScore ? Math.round(m.averageScore) / 10 : null,
    genres: m.genres?.length ? m.genres.join(", ") : null,
    share: m.externalLinks?.find((l) => /myanimelist/i.test(l.site || ""))?.url ?? null,
    episodeCount: m.episodes ?? null,
  };
}

// franchise.ts's watch-order crawl keys each relation by this label (reusing Season.title as the
// label, not the related show's own title — see its `toNode`). AniList's MediaRelation enum has no
// MAL-style "Full Story" counterpart to SUMMARY; COMPILATION (recap movies) maps to it too, and
// non-chronological links (source manga, shared-cast crossovers) collapse to "Other" so they're
// shown but not followed into the watch order.
const SEASON_LABELS: Record<string, string> = {
  SEQUEL: "Sequel",
  PREQUEL: "Prequel",
  PARENT: "Parent Story",
  SIDE_STORY: "Side Story",
  SUMMARY: "Summary",
  COMPILATION: "Summary",
  ALTERNATIVE: "Alternative Version",
  SPIN_OFF: "Spin-off",
  CHARACTER: "Character",
  ADAPTATION: "Other",
  SOURCE: "Other",
  CONTAINS: "Other",
  OTHER: "Other",
};

function toSeasons(m: AniMedia): Season[] {
  return (m.relations?.edges ?? [])
    .filter((e): e is { relationType: string; node: AniMedia } => Boolean(e.node && e.relationType))
    .map((e) => ({ id: String(e.node.id), poster: e.node.coverImage?.large || "", title: SEASON_LABELS[e.relationType] ?? "Other" }));
}

function toPostDetail(m: AniMedia): PostDetail {
  const seasons = toSeasons(m);
  const related: Post[] = (m.relations?.edges ?? [])
    .map((e) => e.node)
    .filter((n): n is AniMedia => Boolean(n))
    .slice(0, 20)
    .map(toPost);
  const similar: Post[] = (m.recommendations?.nodes ?? [])
    .map((n) => n?.mediaRecommendation)
    .filter((n): n is AniMedia => Boolean(n))
    .slice(0, 20)
    .map(toPost);
  return {
    ...toFeatured(m),
    overview: m.description ? m.description.replace(/<[^>]+>/g, "") : null,
    seasons: seasons.length ? seasons : null,
    related: related.length ? related : null,
    similar: similar.length ? similar : null,
    isDemo: false,
  };
}

async function fetchMedia(id: number): Promise<AniMedia> {
  const query = `
    query ($id: Int) {
      Media(id: $id, type: ANIME) {
        ${MEDIA_FIELDS}
        description(asHtml: false)
        externalLinks { site url }
        relations { edges { relationType node { ${MEDIA_FIELDS} } } }
        recommendations(sort: RATING_DESC, perPage: 12) {
          nodes { mediaRecommendation { ${MEDIA_FIELDS} } }
        }
      }
    }
  `;
  const data = await anilistQuery<{ Media: AniMedia }>(query, { id });
  return data.Media;
}

async function fetchPage(variables: Record<string, unknown>, extra = ""): Promise<AniMedia[]> {
  const query = `
    query ($page: Int, $perPage: Int, $search: String, $genre: String, $status: MediaStatus, $sort: [MediaSort], $ids: [Int]) {
      Page(page: $page, perPage: $perPage) {
        media(type: ANIME, search: $search, genre: $genre, status: $status, sort: $sort, id_in: $ids ${extra}) {
          ${MEDIA_FIELDS}
        }
      }
    }
  `;
  const data = await anilistQuery<{ Page: { media: AniMedia[] } }>(query, { page: 1, perPage: 24, ...variables });
  return data.Page.media;
}

// ── Anivexa API (playback) ───────────────────────────────────────────────────

interface AnivexaEpisode {
  id: string; // ready-made relative path, e.g. "watch/anihq/21/sub/anihq-1"
  sourceNumber?: number | string;
  audio: "sub" | "dub";
  number: number;
  title?: string;
  filler?: boolean;
}

interface AnivexaProviderEpisodes {
  error?: string;
  episodes?: { sub?: AnivexaEpisode[]; dub?: AnivexaEpisode[] };
}

type AnivexaEpisodesResponse = Record<string, AnivexaProviderEpisodes | unknown>;

interface AnivexaStream {
  url: string;
  type: string;
  server?: string;
  referer?: string;
  headers?: Record<string, string>;
  playlist_key?: string;
  key?: string;
  isActive?: boolean;
  priority?: number;
}

interface AnivexaWatchResponse {
  streams?: AnivexaStream[];
}

const NON_PROVIDER_KEYS = new Set(["page", "type", "mappings"]);

// Three tested sources per audio track. The selected routes produced readable MPEG-TS/fMP4
// segments; exclude providers that return only embeds, MP4 files, or unsupported encrypted images.
const PROVIDER_LABELS: Record<string, string> = {
  anizone: "AniZone",
  anihq: "AniHQ",
  anipm: "Ani.pm",
  kaa: "KickAssAnime",
  anikoto: "AniKoto",
};
const PROVIDERS_BY_AUDIO: Record<"sub" | "dub", string[]> = {
  sub: ["anizone", "anihq", "anipm"],
  dub: ["anipm", "anikoto", "kaa"],
};
const PROVIDERS = [...new Set([...PROVIDERS_BY_AUDIO.sub, ...PROVIDERS_BY_AUDIO.dub])];

// Full /episodes/:provider.../:anilistId payload, shared by episodes()/servers()/source().
const episodesCache = new Map<string, { at: number; promise: Promise<AnivexaEpisodesResponse> }>();
function fetchEpisodesPayload(postId: string): Promise<AnivexaEpisodesResponse> {
  const hit = episodesCache.get(postId);
  if (hit && Date.now() - hit.at < CACHE_TTL_MS) return hit.promise;
  const path = `/api/episodes/${PROVIDERS.join("/")}/${encodeURIComponent(postId)}`;
  const promise = request<AnivexaEpisodesResponse>(path, { map: "false" });
  episodesCache.set(postId, { at: Date.now(), promise });
  promise.catch(() => episodesCache.delete(postId));
  return promise;
}

function providerEntries(payload: AnivexaEpisodesResponse): Array<[string, AnivexaProviderEpisodes]> {
  return Object.entries(payload).filter(
    ([key, value]) => !NON_PROVIDER_KEYS.has(key) && value && typeof value === "object" && !("error" in (value as object)),
  ) as Array<[string, AnivexaProviderEpisodes]>;
}

export const watchApi = {
  episodes: async (postId: string): Promise<Episode[]> => {
    const payload = await fetchEpisodesPayload(postId);
    const byNumber = new Map<number, { filler: boolean; title?: string }>();
    for (const [, provider] of providerEntries(payload)) {
      for (const list of [provider.episodes?.sub, provider.episodes?.dub]) {
        for (const ep of list ?? []) {
          if (!byNumber.has(ep.number)) byNumber.set(ep.number, { filler: Boolean(ep.filler), title: ep.title });
        }
      }
    }
    return [...byNumber.entries()]
      .sort((a, b) => a[0] - b[0])
      .map(([number, info]) => ({
        id: String(number),
        name: info.title || `Episode ${number}`,
        number: String(number),
        filler: info.filler,
      }));
  },
  servers: async (postId: string, episodeId: string): Promise<Server[]> => {
    const payload = await fetchEpisodesPayload(postId);
    const num = Number(episodeId);
    const servers: Server[] = [];
    const byProvider = new Map(providerEntries(payload));
    for (const audio of ["sub", "dub"] as const) {
      for (const provider of PROVIDERS_BY_AUDIO[audio]) {
        const data = byProvider.get(provider);
        if (!data) continue;
        const ep = data.episodes?.[audio]?.find((e) => e.number === num);
        if (ep?.id) servers.push({ id: ep.id, lang: audio, name: `${PROVIDER_LABELS[provider] ?? provider} (${audio === "sub" ? "Sub" : "Dub"})` });
      }
    }
    return servers;
  },
  // serverId is the Anivexa-provided relative watch path, e.g. "watch/reanime/21/sub/reanime-1".
  source: async (_postId: string, serverId: string): Promise<string> => {
    const watch = await fetchJson<AnivexaWatchResponse>(`/api/${serverId}`, { cache: "no-store" });
    // The player is HLS-only. Exclude MP4/embed responses; the relay handles ReAnime's
    // encrypted manifests and image-wrapped segments.
    const streams = (watch.streams ?? []).filter((s) => {
      const kind = String(s.type ?? "").toLowerCase();
      const isHls = /hls|m3u8|mpegurl/.test(kind) || /\.m3u8(?:$|[?#])/i.test(s.url);
      return isHls;
    });
    const provider = serverId.split("/")[1];
    streams.sort((a, b) => {
      // Live probes show Ani.pm's primary settlement URL can return a dead manifest while its
      // Beta mirror is playable; choose that mirror first when Anivexa supplies both.
      if (provider === "anipm") {
        const betaOrder = Number(b.server === "Beta") - Number(a.server === "Beta");
        if (betaOrder) return betaOrder;
      }
      return Number(Boolean(b.isActive)) - Number(Boolean(a.isActive)) || (b.priority ?? 0) - (a.priority ?? 0);
    });
    const pick = streams[0];
    if (!pick?.url) throw new Error("This server has no video right now — try another one");
    const params = new URLSearchParams({ u: pick.url });
    const headerReferer = Object.entries(pick.headers ?? {}).find(([name]) => name.toLowerCase() === "referer")?.[1];
    const referer = pick.referer || headerReferer || (provider === "reanime" ? "https://flixcloud.cc/" : "");
    if (referer) params.set("ref", referer);
    const playlistKey = pick.playlist_key || pick.key;
    if (playlistKey) params.set("pk", playlistKey);
    return `/hls?${params}`;
  },
};

// ── Catalog ───────────────────────────────────────────────────────────────────

export const api = {
  home: async (): Promise<HomeResponse> => {
    const query = `
      query {
        trending: Page(page: 1, perPage: 20) {
          media(type: ANIME, sort: TRENDING_DESC) { ${MEDIA_FIELDS} }
        }
        airing: Page(page: 1, perPage: 20) {
          media(type: ANIME, status: RELEASING, sort: POPULARITY_DESC) { ${MEDIA_FIELDS} }
        }
        popular: Page(page: 1, perPage: 20) {
          media(type: ANIME, sort: POPULARITY_DESC) { ${MEDIA_FIELDS} }
        }
      }
    `;
    const data = await anilistQuery<{ trending: { media: AniMedia[] }; airing: { media: AniMedia[] }; popular: { media: AniMedia[] } }>(query, {});
    const trending = data.trending.media;
    const airing = data.airing.media;
    const popular = data.popular.media;
    const featuredItem = trending[0] || airing[0] || null;
    const sections: Section[] = [];
    if (trending.length) sections.push({ name: "Trending", posts: trending.map(toPost) });
    if (airing.length) sections.push({ name: "Airing", posts: airing.map(toPost) });
    if (popular.length) sections.push({ name: "Popular", posts: popular.map(toPost) });
    return { featured: featuredItem ? toFeatured(featuredItem) : null, sections };
  },
  categories: async (): Promise<Category[]> => {
    const data = await anilistQuery<{ GenreCollection: string[] }>("query { GenreCollection }", {});
    return (data.GenreCollection ?? []).map((g) => ({ id: g, name: g }));
  },
  post: async (id: string): Promise<PostDetail> => toPostDetail(await fetchMedia(Number(id))),
  latest: async (page: number): Promise<Post[]> => {
    const media = await fetchPage({ page, status: "RELEASING", sort: ["POPULARITY_DESC"] });
    return media.map(toPost);
  },
  category: async (id: string, page: number): Promise<Post[]> => {
    const media = await fetchPage({ page, genre: id, sort: ["POPULARITY_DESC"] });
    return media.map(toPost);
  },
  search: async (query: string, page: number): Promise<Post[]> => {
    const media = await fetchPage({ page, search: query, sort: ["SEARCH_MATCH"] });
    return media.map(toPost);
  },
  myList: async (ids: string[], page: number): Promise<Post[]> => {
    const pageSize = 30;
    const slice = ids.slice((page - 1) * pageSize, page * pageSize).map(Number).filter(Number.isFinite);
    if (!slice.length) return [];
    const media = await fetchPage({ ids: slice, perPage: slice.length });
    const byId = new Map(media.map((m) => [m.id, m]));
    return slice.map((id) => byId.get(id)).filter((m): m is AniMedia => Boolean(m)).map(toPost);
  },
};
