# How KintounTV works

KintounTV is a React and TypeScript app (`src/`) shipped as a website, a Windows desktop app, and an
Android app. The original AniLab API supplies browsing and catalog data. A self-hosted Anivexa API
is used only for episode lists and stream links.

## Request paths

| Data | Request path | Implementation |
| --- | --- | --- |
| Catalog: home, search, genres, title details and franchise relations | `/api/*`, proxied to the original AniLab API | Vite dev proxy, `server.mjs`, `desktop/api.go`, Android `LocalServer.java` |
| AniList-only title search fallback | AniList GraphQL, only when legacy search has no results | `src/api.ts` |
| Playback lookup: episode lists and watch responses | `/playback-api/*`, proxied to Anivexa | Vite dev proxy, `server.mjs`, `desktop/api.go`, Android `LocalServer.java` |
| HLS playlists, keys and media segments | `/hls?u=...` on the app's local origin | `stream.mjs`, `desktop/stream.go`, Android `LocalServer.java` |
| IntroDB skip data | `/skips/introdb` | `stream.mjs`, `desktop/stream.go`, Android `LocalServer.java` |

The legacy catalog drives ordinary home, search, genre and title browsing, including the original
grouped, image-led genre page. AniList is not queried while browsing genres. On a legacy search miss,
AniList search lets users find newer titles; these IDs use the `al:` prefix and their metadata is
seeded from the search response. AniList requests are cached by the client.

When a legacy title is played, its detail title, year and format are matched conservatively against
AniList. The resulting AniList ID is cached on the device. A missing or ambiguous match leaves the
catalog and detail page usable and shows a playback message. If episode metadata is available,
KintounTV still shows episode numbers and reports clearly when Anivexa has no sources. Playback
lookup requests go to Anivexa; the Windows and Node proxies avoid caching `watch/` and `stream/`
responses because they can contain short-lived signed CDN URLs. Episode lists are cached briefly by
the client.

## Playback

The app calls Anivexa's episode route with the selected provider names and a resolved AniList ID:

```text
GET /episodes/{provider}/{provider}/.../{anilistId}?map=false
```

Each provider's episode entries include a ready-to-use watch route. The app requests that route to
resolve stream URLs, then chooses an HLS playlist (`type` indicates HLS or the URL ends in `.m3u8`).
It prefers the Beta mirror when Ani.pm returns one; otherwise it uses the active and higher-priority
HLS stream. The stream's `referer` or `headers.Referer` is passed to the relay. If the API supplies a
`playlist_key` or `key`, that key is carried to the relay too. Playback lookup requests use
`cache: no-store` in the client.

The Windows and web player currently expose three tested HLS providers per audio track:

| Audio | Provider order |
| --- | --- |
| Sub | AniZone, AniHQ, Ani.pm |
| Dub | Ani.pm, AniKoto, KickAssAnime |

These are ordered fallbacks, not a guarantee that every provider has every episode. When a selected
server fails, the player can try the next server for that track. The wider Anivexa API still exposes
other providers, but the Windows/web player does not list them.

The Node and Windows relays fetch the selected playlist and rewrite variant, key, initialization and
segment URIs back through `/hls`, preserving the required referer. They decode Base64-plus-XOR
encoded playlists when a playlist key is supplied, and unwrap the PNG/WebP-wrapped FlixCloud segment
format. Playlist responses are not cached; media segments can be cached privately by the local
relay. Android's separate Java relay in `LocalServer.java` also carries playlist keys through
rewritten URLs and decodes keyed manifests and image-wrapped FlixCloud segments.

### Running the playback API

There is no hosted Anivexa instance supplied by KintounTV. Run the copy in this repository for local
development:

```sh
cd anivexa-api
npm install
npm start
```

It listens on port `4000` by default. In a second terminal at the repository root, the Node web
server and Windows desktop server default to `http://localhost:4000/`; set `ANIVEXA_API_BASE` in the
process environment before starting either if your API is elsewhere. For example, in PowerShell:

```powershell
$env:ANIVEXA_API_BASE = "https://your-api.example/"
npm run dev
# Or use `npm start` after `npm run build`, or launch the desktop executable in this terminal.
```

The Android catalog and playback bases are source constants in
`android/src/app/kintountv/player/LocalServer.java`. Point the playback base at an address reachable
from the phone and rebuild the APK; `localhost` on Android refers to the phone itself. For external
use, deploy the API to a reachable host and follow the deployment guidance in
[`anivexa-api/README.md`](../anivexa-api/README.md). A desktop build also needs that API available
while the app runs.

### Checking provider playback

The provider checker in `anivexa-api/scripts/provider-check.js` can test all providers and both audio
tracks against the running API. It checks episode and watch routes, then verifies HLS manifests and a
bounded media sample where the source permits it. Results depend on the title, network and current
upstream availability; they are not permanent rankings. See the test instructions in
[`anivexa-api/README.md`](../anivexa-api/README.md#local-provider-and-extractor-tests).

## Windows app

`desktop/main.go` embeds the built site in a native executable. It serves the site and local data
routes on `127.0.0.1:47613` and shows them in a WebView2 window. The fixed address keeps the page
origin, and saved data, stable across launches. A second launch focuses the open window. Fullscreen
video makes the window borderless and monitor-sized through the `kintounSetFullscreen` binding
(`window.go`). The WebView2 profile lives in `%LOCALAPPDATA%\KintounTV\WebView2`. Builds from before
the rename used `%LOCALAPPDATA%\AniLab`, and that profile is moved once on first start.

## Android app

The Android shell (`android/src`) is built with the plain SDK tools: aapt2, javac, d8 and apksigner,
without Gradle. The site is bundled in the APK and served from
`https://appassets.androidplatform.net` via `shouldInterceptRequest`. `LocalServer.java` handles
local routes and video fullscreen uses `onShowCustomView`. The playback API base is a Java source
constant, and the Android HLS relay has not yet been brought to feature parity with the Windows/Node
relay; see [Playback](#playback).

## Intro and credits skipping

`src/skips.ts` gets timestamps from [AniSkip](https://api.aniskip.com), community data keyed by
MyAnimeList id. Titles are matched to MAL ids through AniList's search (title, year and format;
cached on the device). AniSkip is queried with the exact episode length, so timings are matched to
the right encode:

- timings from an encode within 5 seconds of ours are skipped automatically;
- timings within 20 seconds are only offered as a **Skip** button;
- anything further off is ignored.

The catalog numbers sequel seasons continuously (season 2 may start at episode 171) while AniSkip
restarts at 1, so episodes are renumbered per season. Coverage depends on AniSkip.

## Sync

`src/sync.ts` talks to Firebase through its REST APIs; there's no SDK.

- **Accounts:** Firebase email/password. A plain username maps to a fixed synthetic email address; a
  real email address also works and enables **Forgot password**. Refresh tokens don't expire on a
  schedule, so each device signs in once.
- **Storage:** one Firestore document per account (`users/{uid}`; field `data` holds the JSON payload).
- **Merging:** every My List add and removal and every history entry is timestamped. For each entry
  the newest change wins; removals and **Clear history** are kept as tombstones (`mergeMyList`,
  `mergeProgress`). Thumbnails stay on the device.
- **When:** on launch, about 3 seconds after a My List change, at most once a minute while watching,
  when the app regains focus, and every 5 minutes.

### Setting up Firebase for your own build

1. In the [Firebase console](https://console.firebase.google.com), create a project.
2. **Authentication → Sign-in method:** enable **Email/Password**.
3. **Firestore Database:** create a database in production mode, then set these **Rules**:

   ```
   rules_version = '2';
   service cloud.firestore {
     match /databases/{database}/documents {
       match /users/{uid} {
         allow read, write: if request.auth != null && request.auth.uid == uid;
       }
     }
   }
   ```

4. **Project settings → Your apps → Web:** register an app, then put its `apiKey` and `projectId` in
   `.env.local` (see `.env.example`) and rebuild.

For local testing, `VITE_FIREBASE_AUTH_EMULATOR` and `VITE_FIREBASE_FIRESTORE_EMULATOR` point the app
at the Firebase emulators.
