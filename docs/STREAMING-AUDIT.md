# Anivexa provider audit

Live audit run on **2026-12-03** against the local Anivexa API using the configured cases in
[`anivexa-api/scripts/provider-cases.json`](../anivexa-api/scripts/provider-cases.json). The checker
visited all 14 providers and both audio tracks (28 combinations), then checked the watch response
and a bounded first media segment or direct file. Results are a snapshot of the tested network and
upstream sites; the configured cases use different AniList IDs, so this is a starting preference
order, not a same-title or long-term uptime benchmark.

## Rank order used by the player

The player requests the full provider set. For each episode it walks these lists in order, skips
providers without that episode, and shows the first three available for each track. The displayed
rank is the provider's position below, so gaps remain visible. This yields up to three Sub and three
Dub choices.

| Rank | Sub | Dub |
| ---: | --- | --- |
| 1 | MMani | Ani.pm |
| 2 | Ani.pm | AniKoto |
| 3 | AniKoto | AnimeGG |
| 4 | AnimeHeaven | Reanime |
| 5 | AniHQ | KickAssAnime |
| 6 | AnimeGG | AniWaves |
| 7 | Reanime | AnimeNoSub |
| 8 | KickAssAnime | AniHQ |
| 9 | AnimeNoSub | AnimeOnsen |
| 10 | AniWaves | Pahenime |
| 11 | AnimeOnsen | AniZone |
| 12 | Pahenime | AnimeDunya |
| 13 | AniZone | AnimeHeaven |
| 14 | AnimeDunya | MMani |

## Observed cases

| Provider | AniList ID | Sub result | Dub result |
| --- | ---: | --- | --- |
| AniHQ | 16498 | 25 episodes; watch and VOE playback verified | 25 catalog entries, but no watch-compatible episode |
| Reanime | 16498 | 50 episodes; manifest resolved, first segment returned HTTP 403 | Same result |
| AniKoto | 16498 | 50 episodes; watch and MegaPlay playback verified | 50 episodes; watch and MegaPlay playback verified |
| AnimeGG | 16498 | 50 episodes; playback probe passed | 50 episodes; playback probe passed |
| AnimeNoSub | 113415 | 24 episodes; watch returned embed-only result | No watch-compatible episode |
| AniZone | 16498 | Provider error | Provider error |
| AniWaves | 101922 | 52 episodes; watch returned embed-only result | 52 episodes; watch returned embed-only result |
| Pahenime | 101922 | Provider error | Provider error |
| KickAssAnime | 16498 | 52 episodes; watch resolved, relay returned HTTP 502 | 52 episodes; watch resolved, relay returned HTTP 502 |
| AnimeDunya | 101922 | No episodes for this title | No episodes for this title |
| AnimeOnsen | 101922 | Provider error | Provider error |
| Ani.pm | 16498 | 50 episodes; playback probe passed | 50 episodes; playback probe passed |
| AnimeHeaven | 16498 | 25 episodes; direct MP4 playback probe passed | No watch-compatible episode |
| MMani | 203473 | 8 episodes; playback probe passed | No watch-compatible episode |

Across the 28 provider/audio checks, 16 watch routes returned HTTP 200, 9 playback probes were
verified, and 3 responses were embed-only. The other checks failed or had no matching watchable
episode. Provider errors and absent title/track coverage are recorded separately by the live checker;
they do not mean the provider has no catalogue for every anime.

The combined 14-provider episode route for AniList ID `16498` also returned HTTP 200 in 6.9 seconds
with the warmed audit cache. Episode 1 had the six expected ranked choices: Sub #1 MMani, #2 Ani.pm,
#3 AniKoto; Dub #1 Ani.pm, #2 AniKoto, #3 AnimeGG. The desktop selector test also confirms that a
missing rank is skipped and the next available provider fills the slot without changing its rank.

Re-run against current upstreams with:

```sh
cd anivexa-api
npm start
# In a second terminal:
npm run test:providers
```

The app's player supports HLS and direct MP4/WebM. It does not play embed-only or DASH responses.
