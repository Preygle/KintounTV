// Browsing and title data use the original AniLab catalog API through /api. Playback lookups use
// the self-hosted Anivexa API through the same local proxy. Legacy catalog IDs are resolved to an
// AniList ID only when a title is opened for playback; AniList is also a search fallback on a
// catalog miss, never the source for ordinary genre browsing.

export interface Post {
  id: string;
  poster: string;
  age: string | null;
  // Present for AniList-only search results so the card can use the search response without
  // refetching a full detail record for every result.
  meta?: Featured;
  // AniList titles and aliases let the opt-in genre supplement avoid catalog duplicates.
  matchTitles?: string[];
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
  native?: string | null;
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
  title { romaji english native }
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

export const ANILIST_GENRES = [
  "Action", "Adventure", "Comedy", "Drama", "Ecchi", "Fantasy", "Hentai", "Horror", "Mahou Shoujo",
  "Mecha", "Music", "Mystery", "Psychological", "Romance", "Sci-Fi", "Slice of Life", "Sports",
  "Supernatural", "Thriller",
] as const;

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

const episodeCountCache = new Map<number, Promise<number | null>>();
function fetchEpisodeCount(id: number): Promise<number | null> {
  const hit = episodeCountCache.get(id);
  if (hit) return hit;
  const query = `query ($id: Int) { Media(id: $id, type: ANIME) { episodes format } }`;
  const promise = anilistQuery<{ Media: { episodes?: number | null; format?: string | null } | null }>(query, { id })
    .then(({ Media }) => Media?.episodes ?? (Media?.format === "MOVIE" ? 1 : null))
    .catch(() => null);
  episodeCountCache.set(id, promise);
  return promise;
}

async function fallbackEpisodeCount(postId: string, aniId: string | null): Promise<number | null> {
  const detail = await api.post(postId).catch(() => null);
  const legacyCount = detail?.episodeCount;
  if (legacyCount && legacyCount > 0 && legacyCount <= 2000) return legacyCount;
  if (aniId && /^\d+$/.test(aniId)) {
    const count = await fetchEpisodeCount(Number(aniId));
    if (count && count > 0 && count <= 2000) return count;
  }
  return null;
}

function placeholderEpisodes(count: number): Episode[] {
  return Array.from({ length: count }, (_, index) => {
    const number = String(index + 1);
    return { id: number, number, name: `Episode ${number}`, filler: false };
  });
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

// Rank every Anivexa provider from the live provider audit, separately for each audio track.
// For each episode, show the three highest-ranked providers that actually list that episode.
const PROVIDER_LABELS: Record<string, string> = {
  anihq: "AniHQ",
  reanime: "Reanime",
  anikoto: "AniKoto",
  animegg: "AnimeGG",
  animenosub: "AnimeNoSub",
  anizone: "AniZone",
  aniwaves: "AniWaves",
  pahenime: "Pahenime",
  kaa: "KickAssAnime",
  animedunya: "AnimeDunya",
  animeonsen: "AnimeOnsen",
  anipm: "Ani.pm",
  animeheaven: "AnimeHeaven",
  mmani: "MMani",
};
const PROVIDER_RANKING: Record<"sub" | "dub", string[]> = {
  sub: ["mmani", "anipm", "anikoto", "animeheaven", "anihq", "animegg", "reanime", "kaa", "animenosub", "aniwaves", "animeonsen", "pahenime", "anizone", "animedunya"],
  dub: ["anipm", "anikoto", "animegg", "reanime", "kaa", "aniwaves", "animenosub", "anihq", "animeonsen", "pahenime", "anizone", "animedunya", "animeheaven", "mmani"],
};
const PROVIDERS = Object.keys(PROVIDER_LABELS);

// Full /episodes/:provider.../:anilistId payload, shared by episodes()/servers()/source().
const episodesCache = new Map<string, { at: number; promise: Promise<AnivexaEpisodesResponse> }>();
function fetchEpisodesPayload(postId: string): Promise<AnivexaEpisodesResponse> {
  const hit = episodesCache.get(postId);
  if (hit && Date.now() - hit.at < CACHE_TTL_MS) return hit.promise;
  const promise = resolvePlaybackAniListId(postId).then((anilistId) => {
    const path = `/playback-api/episodes/${PROVIDERS.join("/")}/${encodeURIComponent(anilistId)}`;
    return request<AnivexaEpisodesResponse>(path, { map: "false" });
  });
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
  playbackId: (postId: string): Promise<string> => resolvePlaybackAniListId(postId),
  episodes: async (postId: string): Promise<Episode[]> => {
    let aniId: string | null = null;
    try {
      aniId = await resolvePlaybackAniListId(postId);
      const payload = await fetchEpisodesPayload(postId);
      const byNumber = new Map<number, { filler: boolean; title?: string }>();
      for (const [, provider] of providerEntries(payload)) {
        for (const list of [provider.episodes?.sub, provider.episodes?.dub]) {
          for (const ep of list ?? []) {
            if (!byNumber.has(ep.number)) byNumber.set(ep.number, { filler: Boolean(ep.filler), title: ep.title });
          }
        }
      }
      if (byNumber.size) {
        return [...byNumber.entries()]
          .sort((a, b) => a[0] - b[0])
          .map(([number, info]) => ({
            id: String(number),
            name: info.title || `Episode ${number}`,
            number: String(number),
            filler: info.filler,
          }));
      }
      const count = await fallbackEpisodeCount(postId, aniId);
      if (count) return placeholderEpisodes(count);
      throw new Error("The catalog entry loaded, but Anivexa has no episode list for this title yet.");
    } catch (error) {
      const count = await fallbackEpisodeCount(postId, aniId).catch(() => null);
      if (count) return placeholderEpisodes(count);
      if (error instanceof Error) throw error;
      throw new Error("Could not load this title's episodes.");
    }
  },
  servers: async (postId: string, episodeId: string): Promise<Server[]> => {
    const payload = await fetchEpisodesPayload(postId);
    if (!providerEntries(payload).length) {
      throw new Error("This title is in the catalog, but Anivexa has no streaming sources for it yet.");
    }
    const num = Number(episodeId);
    const servers: Server[] = [];
    const byProvider = new Map(providerEntries(payload));
    for (const audio of ["sub", "dub"] as const) {
      let shown = 0;
      for (const [index, provider] of PROVIDER_RANKING[audio].entries()) {
        const data = byProvider.get(provider);
        if (!data) continue;
        const ep = data.episodes?.[audio]?.find((e) => e.number === num);
        if (ep?.id) {
          servers.push({ id: ep.id, lang: audio, name: `#${index + 1} ${PROVIDER_LABELS[provider] ?? provider} (${audio === "sub" ? "Sub" : "Dub"})` });
          if (++shown === 3) break;
        }
      }
    }
    if (!servers.length) throw new Error("Anivexa has no SUB or DUB source for this episode yet.");
    return servers;
  },
  // serverId is the Anivexa-provided relative watch path, e.g. "watch/reanime/21/sub/reanime-1".
  source: async (_postId: string, serverId: string): Promise<string> => {
    const watch = await fetchJson<AnivexaWatchResponse>(`/playback-api/${serverId}`, { cache: "no-store" });
    // Prefer adaptive HLS, but keep verified direct video files as a fallback (for example,
    // AnimeHeaven). Embed pages and DASH are not playable in the current player.
    const streams = (watch.streams ?? []).filter((s) => {
      const kind = String(s.type ?? "").toLowerCase();
      const isHls = /hls|m3u8|mpegurl/.test(kind) || /\.m3u8(?:$|[?#])/i.test(s.url);
      const isFile = /mp4|m4v|webm|video|file/.test(kind) || /\.(mp4|m4v|webm)(?:$|[?#])/i.test(s.url);
      return isHls || isFile;
    });
    const provider = serverId.split("/")[1];
    streams.sort((a, b) => {
      const hlsA = /hls|m3u8|mpegurl/i.test(a.type) || /\.m3u8(?:$|[?#])/i.test(a.url);
      const hlsB = /hls|m3u8|mpegurl/i.test(b.type) || /\.m3u8(?:$|[?#])/i.test(b.url);
      if (hlsA !== hlsB) return Number(hlsB) - Number(hlsA);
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
    const kind = String(pick.type ?? "").toLowerCase();
    if (/mp4|m4v|webm|video|file/.test(kind) || /\.(mp4|m4v|webm)(?:$|[?#])/i.test(pick.url)) {
      params.set("format", /webm/.test(kind) || /\.webm(?:$|[?#])/i.test(pick.url) ? "webm" : "file");
    }
    const headerReferer = Object.entries(pick.headers ?? {}).find(([name]) => name.toLowerCase() === "referer")?.[1];
    const referer = pick.referer || headerReferer || (provider === "reanime" ? "https://flixcloud.cc/" : "");
    if (referer) params.set("ref", referer);
    const playlistKey = pick.playlist_key || pick.key;
    if (playlistKey) params.set("pk", playlistKey);
    return `/hls?${params}`;
  },
};

// ── Legacy catalog API ────────────────────────────────────────────────────────

interface LegacyPost { id: string | number; poster?: string | null; age?: string | null }
interface LegacyFeatured {
  id: string | number;
  type?: string | null;
  title: string;
  poster?: string | null;
  status?: string | null;
  runtime?: string | null;
  premiered?: string | null;
  rating?: string | null;
  age?: string | null;
  score?: string | number | null;
  genres?: string | null;
  share?: string | null;
  episodeCount?: number | null;
}
interface LegacyDetail extends LegacyFeatured {
  overview?: string | null;
  seasons?: Array<{ id: string | number; poster?: string | null; title: string }> | null;
  related?: LegacyPost[] | null;
  similar?: LegacyPost[] | null;
  isDemo?: boolean;
}
interface LegacyPostsResponse { posts?: LegacyPost[] | null }

function legacyPost(post: LegacyPost): Post {
  return { id: String(post.id), poster: post.poster ?? "", age: post.age ?? null };
}

function legacyFeatured(post: LegacyFeatured): Featured {
  const count = Number(post.episodeCount);
  return {
    id: String(post.id),
    type: post.type ?? null,
    title: post.title ?? "",
    poster: post.poster ?? "",
    status: post.status ?? null,
    runtime: post.runtime ?? null,
    premiered: post.premiered ?? null,
    rating: post.rating ?? null,
    age: post.age ?? null,
    score: post.score ?? null,
    genres: post.genres ?? null,
    share: post.share ?? null,
    episodeCount: Number.isFinite(count) && count > 0 ? count : null,
  };
}

function legacyDetail(post: LegacyDetail): PostDetail {
  return {
    ...legacyFeatured(post),
    overview: post.overview ?? null,
    seasons: post.seasons?.map((s) => ({ id: String(s.id), poster: s.poster ?? "", title: s.title })) ?? null,
    related: post.related?.map(legacyPost) ?? null,
    similar: post.similar?.map(legacyPost) ?? null,
    isDemo: Boolean(post.isDemo),
  };
}

const ANI_POST_PREFIX = "al:";
const LEGACY_ID_FLOOR = 1_000_000_000;
const isAniListNumericId = (id: string) => /^\d+$/.test(id) && Number(id) > 0 && Number(id) < LEGACY_ID_FLOOR;
const PLAYBACK_MAP_KEY = "kintoun.playback-id-map";
const playbackIdMap = new Map<string, string>();
const playbackIdPending = new Map<string, Promise<string>>();
try {
  const saved = JSON.parse(localStorage.getItem(PLAYBACK_MAP_KEY) ?? "{}") as Record<string, string>;
  for (const [oldId, aniId] of Object.entries(saved)) if (/^\d+$/.test(aniId)) playbackIdMap.set(oldId, aniId);
} catch {
  // Mapping cache is an optimisation; the catalog and playback APIs remain the source of truth.
}

function savePlaybackId(oldId: string, aniId: string) {
  playbackIdMap.set(oldId, aniId);
  try {
    localStorage.setItem(PLAYBACK_MAP_KEY, JSON.stringify(Object.fromEntries(playbackIdMap)));
  } catch {
    // The mapping is cached in memory for this session if local storage is unavailable.
  }
}

function normalizedTitle(title: string): string {
  return title.normalize("NFKD").replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
}

async function resolvePlaybackAniListId(postId: string): Promise<string> {
  if (postId.startsWith(ANI_POST_PREFIX)) {
    const id = postId.slice(ANI_POST_PREFIX.length);
    if (/^\d+$/.test(id)) return id;
    throw new Error("This title has an invalid AniList playback ID.");
  }
  // Before the catalog was restored, AniList IDs were stored without a namespace in local data.
  if (isAniListNumericId(postId)) return postId;
  const cached = playbackIdMap.get(postId);
  if (cached) return cached;
  const pending = playbackIdPending.get(postId);
  if (pending) return pending;

  const promise = (async () => {
    const detail = await api.post(postId);
    const title = detail.title.trim();
    if (!title) throw new Error("This title is in the catalog, but has no title to match with the streaming service.");
    const year = Number(detail.premiered?.match(/\d{4}/)?.[0]) || null;
    const found = await fetchPage({ search: title, sort: ["SEARCH_MATCH"], perPage: 25 });
    const target = normalizedTitle(title);
    let matches = target
      ? found.filter((m) => [m.title.english, m.title.romaji, m.title.native].some((name) => name && normalizedTitle(name) === target))
      : [];
    if (year) matches = matches.filter((m) => m.seasonYear === year);
    const legacyType = (detail.type ?? "").toLowerCase();
    const expectedFormat = /movie/.test(legacyType)
      ? "MOVIE"
      : /tv\s*short/.test(legacyType)
        ? "TV_SHORT"
        : /\b(tv|series)\b/.test(legacyType)
          ? "TV"
          : /\bova\b/.test(legacyType)
            ? "OVA"
            : /\bona\b/.test(legacyType)
              ? "ONA"
              : /special/.test(legacyType)
                ? "SPECIAL"
                : null;
    if (expectedFormat) matches = matches.filter((m) => m.format === expectedFormat);
    if (matches.length !== 1) {
      throw new Error("This title is in the catalog, but the streaming service has no safe AniList match for it yet.");
    }
    const aniId = String(matches[0].id);
    savePlaybackId(postId, aniId);
    return aniId;
  })().finally(() => playbackIdPending.delete(postId));
  playbackIdPending.set(postId, promise);
  return promise;
}

function anilistPost(media: AniMedia, id = `${ANI_POST_PREFIX}${media.id}`): Post {
  return {
    id,
    poster: media.coverImage?.large ?? "",
    age: media.isAdult ? "18+" : null,
    meta: { ...toFeatured(media), id },
    matchTitles: [media.title.english, media.title.romaji, media.title.native].filter((title): title is string => Boolean(title)),
  };
}

function anilistDetail(media: AniMedia): PostDetail {
  const detail = toPostDetail(media);
  const prefix = (id: string) => `${ANI_POST_PREFIX}${id}`;
  return {
    ...detail,
    id: prefix(detail.id),
    seasons: detail.seasons?.map((s) => ({ ...s, id: prefix(s.id) })) ?? null,
    related: detail.related?.map((p) => ({ ...p, id: prefix(p.id) })) ?? null,
    similar: detail.similar?.map((p) => ({ ...p, id: prefix(p.id) })) ?? null,
  };
}

export const api = {
  home: async (): Promise<HomeResponse> => {
    const data = await request<{ featured?: LegacyFeatured | null; sections?: Array<{ name: string; posts?: LegacyPost[] }> }>("/api/home");
    return {
      featured: data.featured ? legacyFeatured(data.featured) : null,
      sections: (data.sections ?? []).map((s) => ({ name: s.name, posts: (s.posts ?? []).map(legacyPost) })),
    };
  },
  categories: async (): Promise<Category[]> => {
    const data = await request<{ categories?: Array<{ id: string | number; name: string }> }>("/api/categories");
    return (data.categories ?? []).map((c) => ({ id: String(c.id), name: c.name }));
  },
  post: async (id: string): Promise<PostDetail> => {
    if (id.startsWith(ANI_POST_PREFIX)) {
      const aniId = id.slice(ANI_POST_PREFIX.length);
      if (!/^\d+$/.test(aniId)) throw new Error("This title has an invalid AniList ID.");
      return anilistDetail(await fetchMedia(Number(aniId)));
    }
    if (!/^\d+$/.test(id)) throw new Error("This title has an invalid catalog ID.");
    if (isAniListNumericId(id)) return anilistDetail(await fetchMedia(Number(id)));
    return legacyDetail(await request<LegacyDetail>("/api/post", { id: Number(id) }));
  },
  latest: async (page: number): Promise<Post[]> => {
    const data = await request<LegacyPostsResponse>("/api/latest", { page });
    return (data.posts ?? []).map(legacyPost);
  },
  category: async (id: string, page: number): Promise<Post[]> => {
    const data = await request<LegacyPostsResponse>("/api/category", { id, page });
    return (data.posts ?? []).map(legacyPost);
  },
  anilistCategory: async (genre: string, page: number): Promise<Post[]> => {
    if (!(ANILIST_GENRES as readonly string[]).includes(genre)) throw new Error(`AniList does not list ${genre} as a genre.`);
    const media = await fetchPage({ page, perPage: 24, genre, sort: ["POPULARITY_DESC"] });
    return media.map((item) => anilistPost(item));
  },
  search: async (query: string, page: number): Promise<Post[]> => {
    const data = await request<LegacyPostsResponse>("/api/search", { query, page });
    const legacy = (data.posts ?? []).map(legacyPost);
    if (legacy.length || page !== 1 || query.trim().length < 6) return legacy;
    // Newer catalog entries stay discoverable without making AniList part of everyday browsing.
    const media = await fetchPage({ search: query.trim(), sort: ["SEARCH_MATCH"] });
    return media.map((item) => anilistPost(item));
  },
  myList: async (ids: string[], page: number): Promise<Post[]> => {
    const pageSize = 30;
    const slice = ids.slice((page - 1) * pageSize, page * pageSize);
    if (!slice.length) return [];
    const legacyIds = slice.filter((id) => /^\d+$/.test(id) && Number(id) >= LEGACY_ID_FLOOR);
    const aniIds = slice
      .filter((id) => id.startsWith(ANI_POST_PREFIX) || isAniListNumericId(id))
      .map((id) => (id.startsWith(ANI_POST_PREFIX) ? id.slice(ANI_POST_PREFIX.length) : id))
      .filter((id) => /^\d+$/.test(id));
    const [legacy, media] = await Promise.all([
      legacyIds.length ? request<LegacyPostsResponse>("/api/list", { page, ids: legacyIds.join(",") }) : Promise.resolve({ posts: [] }),
      aniIds.length ? fetchPage({ ids: aniIds.map(Number), perPage: aniIds.length }) : Promise.resolve([]),
    ]);
    const byId = new Map<string, Post>();
    for (const post of legacy.posts ?? []) byId.set(String(post.id), legacyPost(post));
    for (const item of media) {
      const prefixed = `${ANI_POST_PREFIX}${item.id}`;
      byId.set(prefixed, anilistPost(item));
      byId.set(String(item.id), anilistPost(item, String(item.id)));
    }
    return slice.map((id) => byId.get(id)).filter((post): post is Post => !!post);
  },
};
