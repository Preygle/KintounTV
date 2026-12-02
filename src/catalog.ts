// Per-title details for cards. Catalog lists only carry an id and a poster, so each card's title,
// rating, format, genres and episode count are looked up per title as the card scrolls into view,
// a few at a time, and cached on the device so revisits are instant.
import { useEffect, useState } from "react";
import { api, type Featured, type Post } from "./api";
import { bannerFor, cachedBanner } from "./skips";

export interface PostMeta {
  id: string;
  title: string;
  type: string | null; // TV, Movie, OVA, ONA, Special
  score: number | null;
  status: string | null; // Currently Airing, Finished Airing, Not yet aired
  genres: string[];
  premiered: string | null; // "Spring 2013"
  year: number | null;
  runtime: string | null;
  age: string | null;
  poster: string;
  episodeCount: number | null;
}

/** Genre filters offered on Home (Trending) and Search. */
export const GENRES = ["All", "Action", "Adventure", "Comedy", "Drama", "Fantasy", "Romance", "Slice of Life"];

const META_KEY = "kintoun.meta";
const META_TTL = 24 * 3600000;
const MAX_ENTRIES = 1500;

function load<T>(key: string): Map<string, T> {
  try {
    return new Map(Object.entries(JSON.parse(localStorage.getItem(key) ?? "{}") as Record<string, T>).map(([k, v]) => [String(k), v]));
  } catch {
    return new Map();
  }
}

const metas = load<{ m: PostMeta; at: number }>(META_KEY);
let saveTimer = 0;
function persist() {
  clearTimeout(saveTimer);
  saveTimer = window.setTimeout(() => {
    const recent = [...metas.entries()].sort((a, b) => b[1].at - a[1].at).slice(0, MAX_ENTRIES);
    try {
      localStorage.setItem(META_KEY, JSON.stringify(Object.fromEntries(recent)));
    } catch {
      // storage full: the cache is only an optimisation
    }
  }, 1000);
}

/** A few requests at a time, so a page of cards doesn't flood the catalog. */
function limiter(max: number) {
  let active = 0;
  const waiting: (() => void)[] = [];
  return async <T>(task: () => Promise<T>): Promise<T> => {
    while (active >= max) await new Promise<void>((resolve) => waiting.push(resolve));
    active++;
    try {
      return await task();
    } finally {
      active--;
      waiting.shift()?.();
    }
  };
}
const metaQueue = limiter(6);

export function toMeta(p: Featured): PostMeta {
  const score = Number(p.score);
  return {
    id: p.id,
    title: p.title,
    type: p.type,
    score: Number.isFinite(score) && score > 0 ? score : null,
    status: p.status,
    genres: (p.genres ?? "").split(",").map((g) => g.trim()).filter(Boolean),
    premiered: p.premiered,
    year: Number(p.premiered?.match(/\d{4}/)?.[0]) || null,
    runtime: p.runtime,
    age: p.age,
    poster: p.poster,
    episodeCount: p.episodeCount,
  };
}

/** Records details already in hand (a detail page, the featured title) so cards don't refetch them. */
export function rememberMeta(p: Featured) {
  metas.set(p.id, { m: toMeta(p), at: Date.now() });
  persist();
}

export function cachedMeta(id: string): PostMeta | null {
  const hit = metas.get(id);
  return hit && Date.now() - hit.at < META_TTL ? hit.m : null;
}

const metaPending = new Map<string, Promise<PostMeta>>();
export function loadMeta(id: string): Promise<PostMeta> {
  const hit = cachedMeta(id);
  if (hit) return Promise.resolve(hit);
  let p = metaPending.get(id);
  if (!p) {
    p = metaQueue(() => api.post(id))
      .then((detail) => {
        rememberMeta(detail);
        return toMeta(detail);
      })
      .finally(() => metaPending.delete(id));
    metaPending.set(id, p);
  }
  return p;
}

// Episode count is AniList's own `episodes` total (part of the cheap metadata lookup), not a
// call to the streaming source: that used to fetch the full multi-provider playback aggregation
// just to count the list, which could take a minute cold and stalled Continue Watching/History
// cards. The count is approximate for a currently-airing show (AniList's `episodes` total isn't
// always kept current), but it is right for any finished show and fast everywhere.
export function cachedEpisodes(id: string): number | null {
  return cachedMeta(id)?.episodeCount ?? null;
}

export function loadEpisodes(id: string): Promise<number | null> {
  return loadMeta(id).then((m) => m.episodeCount);
}

// One shared observer: cards ask for their data when they come within a screen of the viewport.
const visibleCallbacks = new Map<Element, () => void>();
let observer: IntersectionObserver | null = null;
function whenVisible(el: Element, cb: () => void): () => void {
  observer ??= new IntersectionObserver(
    (entries) => {
      for (const e of entries) {
        if (!e.isIntersecting) continue;
        observer!.unobserve(e.target);
        visibleCallbacks.get(e.target)?.();
        visibleCallbacks.delete(e.target);
      }
    },
    { rootMargin: "300px" },
  );
  visibleCallbacks.set(el, cb);
  observer.observe(el);
  return () => {
    visibleCallbacks.delete(el);
    observer?.unobserve(el);
  };
}

/** Details for a card, loaded once `ref` is near the viewport (immediately without a ref). */
export function useMeta(id: string, ref?: React.RefObject<Element>, enabled = true, supplied?: Featured): PostMeta | null {
  const [meta, setMeta] = useState(() => cachedMeta(id) ?? (supplied ? toMeta(supplied) : null));
  useEffect(() => {
    if (enabled && supplied && !cachedMeta(id)) rememberMeta(supplied);
    const hit = enabled ? cachedMeta(id) ?? (supplied ? toMeta(supplied) : null) : null;
    setMeta(hit);
    if (hit || !enabled) return;
    let live = true;
    const fetch = () => loadMeta(id).then((m) => live && setMeta(m), () => {});
    const stop = ref?.current ? whenVisible(ref.current, fetch) : (fetch(), undefined);
    return () => {
      live = false;
      stop?.();
    };
  }, [id, ref, enabled, supplied]);
  return meta;
}

/** Episode count for a card, loaded once `ref` is near the viewport; skipped when `wanted` is false. */
export function useEpisodeCount(id: string, ref: React.RefObject<Element> | undefined, wanted = true): number | null {
  const [count, setCount] = useState(() => cachedEpisodes(id));
  useEffect(() => {
    const hit = cachedEpisodes(id);
    setCount(hit);
    if (hit != null || !wanted) return;
    let live = true;
    const fetch = () => loadEpisodes(id).then((n) => live && setCount(n));
    const stop = ref?.current ? whenVisible(ref.current, fetch) : (fetch(), undefined);
    return () => {
      live = false;
      stop?.();
    };
  }, [id, ref, wanted]);
  return count;
}

/** Details for a whole list at once (filters need every item's genres); `enabled` defers the work. */
export function useMetas(ids: string[], enabled: boolean, posts: Post[] = []): { metas: Map<string, PostMeta>; pending: number } {
  const key = ids.join(",");
  const seedKey = posts.filter((p) => p.meta).map((p) => p.id).join(",");
  const [state, setState] = useState<{ key: string; metas: Map<string, PostMeta>; failed: number }>({ key: "", metas: new Map(), failed: 0 });
  useEffect(() => {
    const known = new Map<string, PostMeta>();
    const supplied = new Map(posts.filter((p) => p.meta).map((p) => [p.id, p.meta!]));
    for (const id of ids) {
      const hit = cachedMeta(id);
      if (hit) known.set(id, hit);
      else if (supplied.has(id)) {
        const meta = toMeta(supplied.get(id)!);
        known.set(id, meta);
        rememberMeta(supplied.get(id)!);
      }
    }
    setState({ key, metas: known, failed: 0 });
    if (!enabled) return;
    let live = true;
    for (const id of ids) {
      if (known.has(id)) continue;
      loadMeta(id).then(
        (m) => live && setState((s) => (s.key === key ? { ...s, metas: new Map(s.metas).set(id, m) } : s)),
        () => live && setState((s) => (s.key === key ? { ...s, failed: s.failed + 1 } : s)),
      );
    }
    return () => {
      live = false;
    };
  }, [key, enabled, seedKey]);
  const current = state.key === key;
  const metasNow = current ? state.metas : new Map<string, PostMeta>();
  return { metas: metasNow, pending: Math.max(0, ids.length - metasNow.size - (current ? state.failed : 0)) };
}

/** Wide artwork for a title (AniList banner), or null; looked up only while `enabled`. */
export function useBanner(postId: string, title: string | undefined, enabled = true): string | null {
  const [banner, setBanner] = useState(() => cachedBanner(postId) ?? null);
  useEffect(() => {
    const hit = cachedBanner(postId);
    setBanner(hit ?? null);
    if (hit !== undefined || !enabled || !title) return;
    let live = true;
    const meta = cachedMeta(postId);
    bannerFor({ postId, title, type: meta?.type, premiered: meta?.premiered }).then((b) => live && setBanner(b));
    return () => {
      live = false;
    };
  }, [postId, title, enabled]);
  return banner;
}
