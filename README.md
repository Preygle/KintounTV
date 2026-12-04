<div align="center">

<h1><img src="public/logo.png" width="420" alt="KintounTV"></h1>

**Ad-free anime streaming for Windows and Android: an in-app player, automatic intro skipping and
cross-device sync.**

[![Latest release](https://img.shields.io/github/v/release/Preygle/KintounTV?label=release&color=7c5cff)](https://github.com/Preygle/KintounTV/releases/latest)
[![Windows downloads](https://img.shields.io/endpoint?url=https%3A%2F%2Fraw.githubusercontent.com%2FPreygle%2FKintounTV%2Fstats%2Fbadges%2Fwindows.json)](https://github.com/Preygle/KintounTV/blob/stats/DOWNLOADS.md)
[![Android downloads](https://img.shields.io/endpoint?url=https%3A%2F%2Fraw.githubusercontent.com%2FPreygle%2FKintounTV%2Fstats%2Fbadges%2Fandroid.json)](https://github.com/Preygle/KintounTV/blob/stats/DOWNLOADS.md)
[![Total downloads](https://img.shields.io/endpoint?url=https%3A%2F%2Fraw.githubusercontent.com%2FPreygle%2FKintounTV%2Fstats%2Fbadges%2Ftotal.json)](https://github.com/Preygle/KintounTV/blob/stats/DOWNLOADS.md)
[![CI](https://github.com/Preygle/KintounTV/actions/workflows/ci.yml/badge.svg)](https://github.com/Preygle/KintounTV/actions/workflows/ci.yml)

[**Download for Windows**](https://github.com/Preygle/KintounTV/releases/latest/download/KintounTV.exe)
&nbsp;·&nbsp;
[**Download for Android**](https://github.com/Preygle/KintounTV/releases/latest/download/KintounTV.apk)
&nbsp;·&nbsp;
[All releases](https://github.com/Preygle/KintounTV/releases)

<img src="docs/screenshots/home.jpg" alt="KintounTV home screen" width="100%">

</div>

*Kintoun* (筋斗雲) is the Flying Nimbus from Dragon Ball: hop on and go.

## Features

- **Watch in the app.** No external player, no ads, no pop-ups and no analytics.
- **Made for browsing.** Every poster shows its title, rating, format and episode count; search
  with Ctrl + K, filter by genre, and get notified when airing shows you follow get new episodes.
- **A real player.** Quality selection, subtitles when the stream has them, playback speed,
  keyboard shortcuts, and true fullscreen with controls that hide while you watch.
- **Timeline previews.** Hover over the seek bar (or drag it on Android) to see the frame at that
  point before you jump.
- **Downloads.** Save an episode, a few, or a whole season and watch offline, right in the app.
- **Touch gestures.** Tap to pause, double-tap the sides to skip 5 seconds.
- **Updates itself.** A banner offers new versions; Windows installs and restarts, Android opens its installer.
- **Skips intros, recaps and credits** automatically, using community timings from
  [AniSkip](https://aniskip.com), with [TheIntroDB](https://theintrodb.org) and [IntroDB](https://introdb.app) as fallbacks. Turn it on or off right under the player.
- **Binge mode.** Next episode and auto-next keep you in fullscreen. If a server fails, the next
  SUB/DUB server takes over automatically.
- **Watch order at a glance.** Every franchise as a flow chart: seasons in order with arrows, and
  movies, OVAs, recaps and spin-offs branching off where they fit, each with its art, format and
  episode count.
- **Continue Watching and History.** Pick up where you left off, with history grouped by day.
- **Sync across devices.** Sign in with a username and password once, and My List and history follow
  you between Windows and Android.
- **Self-hosted playback on Android.** The APK bundles Anivexa and its Node runtime, so playback
  needs no separately hosted backend. The APK is larger because it includes the streaming engine.

## Screenshots

<img src="docs/screenshots/watch-order.jpg" alt="Watch order flow chart for Attack on Titan" width="100%">

| Player | Details | Phone |
| :---: | :---: | :---: |
| <img src="docs/screenshots/player.jpg" alt="Player with intro and credits markers on the seek bar" width="400"> | <img src="docs/screenshots/details.jpg" alt="Anime details page" width="400"> | <img src="docs/screenshots/mobile.jpg" alt="Home screen on a phone" width="160"> |

## Install

### Windows 10 / 11

1. Download [`KintounTV.exe`](https://github.com/Preygle/KintounTV/releases/latest/download/KintounTV.exe).
2. Run it. There is no installer: put it anywhere and pin it to Start or the taskbar.
3. If Windows SmartScreen warns about an unrecognized app, choose **More info → Run anyway**. The
   app isn't code-signed yet.

It uses the Microsoft Edge WebView2 Runtime, which comes with Windows 11 and current Windows 10.

### Android 7+

1. On your phone, download [`KintounTV.apk`](https://github.com/Preygle/KintounTV/releases/latest/download/KintounTV.apk).
2. Open it and allow your browser to install apps when Android asks.

### Verify a download (optional)

Each release includes `SHA256SUMS.txt`. Compare it with `certutil -hashfile KintounTV.exe SHA256`
on Windows, or `sha256sum KintounTV.apk` elsewhere.

## Download stats

Downloads of every release file are recorded per platform:

- **Badges** at the top of this page show all-time Windows, Android and total downloads.
- **[DOWNLOADS.md](https://github.com/Preygle/KintounTV/blob/stats/DOWNLOADS.md)** breaks them down by
  release, with the last 30 days.
- **[history.csv](https://github.com/Preygle/KintounTV/blob/stats/history.csv)** keeps one row per day,
  ready for a spreadsheet.

The [Download stats workflow](.github/workflows/download-stats.yml) reads the counts from GitHub's
releases API every 6 hours and whenever a release is published, and commits them to the `stats`
branch. To see live numbers yourself:

```sh
gh release view --repo Preygle/KintounTV --json assets --jq '.assets[] | "\(.name): \(.downloadCount)"'
```

## Using the player

| Key | Action |
| --- | --- |
| <kbd>Space</kbd> / <kbd>K</kbd> | Play / pause |
| <kbd>←</kbd> / <kbd>J</kbd>, <kbd>→</kbd> / <kbd>L</kbd> | Back / forward 5 seconds |
| <kbd>↑</kbd> / <kbd>↓</kbd> | Volume |
| <kbd>M</kbd> | Mute |
| <kbd>A</kbd> / <kbd>D</kbd> | Slower / faster (0.1× steps) |
| <kbd>F</kbd> or double-click | Fullscreen |
| <kbd>N</kbd> / <kbd>P</kbd> | Next / previous episode |

Quality, speed, subtitles and skip behaviour are under the ⚙ button. **Auto-skip intro** and
**Auto-next** are under the player. When skipping is off, a **Skip** button still appears during
intros and credits.

## Accounts and sync

Accounts are optional; everything works signed out, saved on the device. Sign in from the top-right
corner with a **username** and **password**, and use the same details on your other devices. Use an
email address as the username if you want **Forgot password** to work.

Each device signs in once. My List syncs a few seconds after a change, and watch progress about once a
minute while you watch. Other devices pick up changes when they're opened. Data is stored with
Firebase, and each account can only read its own data.

## Playback backend

Browsing, search, title details and the image-led genre guide use the original AniLab catalog API.
Anivexa is used only for episode lists and stream links. The Android APK bundles Anivexa and a
Node.js 24 mobile runtime; it starts the backend inside the app and connects over a private Unix
socket. Android does not need a separate playback server. It still needs internet access to reach
the catalog, AniList and the streaming providers.

Windows development builds start the packaged Anivexa backend automatically when KintounTV opens.
The desktop build installs its API files and production dependencies alongside the executable and
uses Node.js 22 or newer from `PATH` (or the standard Windows install locations). If Anivexa is
already healthy on `localhost:4000`, the app reuses it. For web development, start the API with
`cd anivexa-api`, `npm install`, then `npm start`. Both default to `http://localhost:4000/`; set
`ANIVEXA_API_BASE` before starting KintounTV if your API runs elsewhere. To point catalog traffic at
another compatible AniLab API, set `ANILAB_API_BASE` (default `https://anilab2.amdapi.click/api/`).
Desktop backend startup failures are written to `%LOCALAPPDATA%\KintounTV\Logs\anivexa.log` and
reported by playback requests.

Legacy catalog IDs are matched to AniList IDs only when playback is requested, then cached on the
device. A missing or ambiguous match does not prevent the catalog title from opening. If episode
metadata is available, the app can still show the episode numbers and reports clearly when Anivexa
has no sources for them. Titles found by AniList search but absent from the legacy catalog are
searchable. Genre browsing keeps the legacy catalogue and image-led guide; **Show more** optionally
adds AniList results for one selected genre and filters titles already in the legacy results.

The player ranks all 14 Anivexa providers separately for subtitles and dubs, then shows up to the
three highest-ranked services that list the selected episode. This can provide up to six choices
per episode, with each service's overall rank shown. Direct MP4/WebM sources are supported alongside
HLS; embed-only and DASH responses are skipped. Provider availability changes by title and upstream
conditions. See [the playback architecture](docs/ARCHITECTURE.md#playback) and the
[live provider audit](docs/STREAMING-AUDIT.md) for ranking, fallback, and relay behavior.

## Build from source

Requirements: [Node.js](https://nodejs.org) 20+ and [Go](https://go.dev) 1.24+ for Windows; the
Android SDK (`platforms;android-35`, `build-tools;35.0.0`) and JDK 17+ for Android. The first
Android build downloads pinned Node Mobile, JNA and C++ runtime artifacts, verifies their SHA-256
hashes and includes them in the APK; it does not need a separately deployed API server.

```sh
npm install
npm run dev               # web app with hot reload: http://localhost:5173
npm run desktop:build     # -> desktop/bin/KintounTV.exe
npm run desktop:install   # build, install to %LOCALAPPDATA%\Programs\KintounTV, add a Desktop shortcut
npm run android:build     # -> android/build/KintounTV.apk  (add -- --debug for a debuggable build)
npm run build && npm start   # web app in production mode: http://localhost:4173
```

**Sync in your own builds.** It needs a Firebase project. Copy `.env.example` to `.env.local` and fill
in its `apiKey` and `projectId`; see [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md#sync) for the
one-time setup and security rules. Without them, the app runs normally with sync turned off.

**Releasing.** Bump `version` in `package.json`, add a section to [CHANGELOG.md](CHANGELOG.md), commit,
then run `npm run release`. It builds both apps, writes checksums, tags the version and publishes the
GitHub release. The Android release key is created on the first build under
`%LOCALAPPDATA%\KintounTV\android`. Back it up: updates must be signed with the same key.

## Project layout

```
src/            web app (React + TypeScript + Vite): pages, player, sync
desktop/        Windows app: Go + WebView2 shell, local API/stream server, icon and version info
android/        Android app: WebView shell and local server in Java, built with the plain SDK tools
scripts/        release script
docs/           architecture notes and screenshots
server.mjs      Node server for the web app (static files + /api + streaming)
```

How it works, including the current catalog, playback backend and intro-skip matching, is described
in [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md).

## Disclaimer

KintounTV does not host any video. It is a client for catalog and streaming services run by third
parties, and plays what they provide. Availability depends on those services, and some networks (for
example campus web filters) block them. This project is not affiliated with any of them, or with the
owners of Dragon Ball.
