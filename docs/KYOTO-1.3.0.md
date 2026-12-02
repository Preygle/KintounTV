# KYOTO Player 1.3.0: reverse-engineering notes

Static analysis of the KYOTO Player Android app (`com.kyotoplayer`), the external player AniLab
hands episodes to. KintounTV's streaming (`desktop/stream.go`, `stream.mjs`,
`android/.../LocalServer.java`) was modeled on **1.2.6**. This document covers **1.3.0**, pulled
from the user's phone on 2026-11-01, and compares it with 1.2.9 where that helps.

**Method.** Everything here comes from the shipped artifacts. The APK was decompiled with REA
(JADX headless 0.7.1). Retrofit annotations were read directly from the DEX annotation tables, and
the native library was scanned for exports, imports and strings. **Nothing was executed and no
requests were sent to KYOTO's servers.** Each claim is tagged:

- **Observed**: read directly from decompiled code or the DEX/ELF.
- **Inferred**: a reasoned reading of obfuscated code, such as library identities behind R8 names.
- **Unknown**: not established by this pass.

Evidence IDs (`ev_…`) are REA evidence records from this session. The full list is in the
[appendix](#appendix-artifacts-and-evidence).

---

## 1. Artifact

| | |
|---|---|
| Package / version | `com.kyotoplayer` 1.3.0 (versionCode 130) |
| Source | Installed from Google Play (`com.android.vending`); pulled over adb from a moto g73 5G (`ZD222BPS8C`) |
| Installed / updated | first install 2026-06-29, last update 2026-11-01 10:49 |
| APK set | `base.apk`, `split_config.arm64_v8a.apk`, `split_config.en.apk` |
| SDK | minSdk 32, targetSdk 37 |
| Size | 8,203 classes; single `classes.dex` |
| Build | R8 full mode 9.4.24, release; only 37 app classes keep their names (models, activities, `NativeSigner`) |
| Native libs | `libkyoto.so` (228,448 B, arm64), `libdatastore_shared_counter.so` (AndroidX) |
| Wrappers | PairIP application wrapper (`com.pairip.application.Application`) plus PairIP license check |

### Components (manifest, observed `ev_c4647cdd…`)

- `ui.screens.MainActivity`: launcher. Shows the user's saved "videos" list and an add-video dialog.
- `ui.screens.EpisodesActivity`: **the hand-off entry point** (exported). See §3.
- `ui.screens.PlayerActivity`: not exported, landscape, ExoPlayer (media3).
- `ui.screens.DownloadsActivity`, `SeriesDownloadsActivity`: offline downloads.
- `download.MyDownloadService`: media3 `DownloadService`, foreground type `dataSync`.
- `download.DownloadActionReceiver`: pause/resume/cancel actions (`com.kyotoplayer.download.PAUSE`, `RESUME_ALL`, …).
- AdMob (`AdActivity`, `MobileAdsInitProvider`), Firebase Analytics/Crashlytics, UMP consent, Play install referrer.
- Permissions: INTERNET, ACCESS_NETWORK_STATE, POST_NOTIFICATIONS, FOREGROUND_SERVICE(_DATA_SYNC), WAKE_LOCK, RECEIVE_BOOT_COMPLETED, AD_ID and AdServices, `com.android.vending.CHECK_LICENSE`.

---

## 2. Architecture

```
MainApp.onCreate
 ├─ ib (DI container, 9 lazy singletons built by hb.b)        ev_6decc9a4… ev_74fedac6…
 │   ├─ hc   AppStorage (DataStore "com.kyotoplayer_data_store")
 │   ├─ cz1  OkHttp client for the API  ── l8 signing interceptor
 │   ├─ j8   Retrofit interface  (baseUrl https://api.kyotoplayer.com/)
 │   ├─ z30  Content repository (series/seasons/episodes/servers/stream/player)
 │   ├─ ck1  Telemetry (/log)
 │   ├─ v43  Update checker (/update)
 │   └─ qk2, gk0, tk0  download planning / storage / manager
 ├─ FirebaseAnalytics enabled
 ├─ UMP consent ("AdConsent") → MobileAds init
 └─ activity lifecycle callbacks
```
(observed, `MainApp.onCreate` `ev_812928b5…`)

The API client is OkHttp with connect 15 s, read 30 s, write 30 s and call 45 s timeouts, and
retry-on-connection-failure on (the field mapping is inferred). It carries one app interceptor,
`l8` (§4). It uses the **system DNS** only; DoH is used for media, not for the API (§6).

---

## 3. Entry point: how a title reaches KYOTO

`EpisodesActivity.onCreate` (observed, `ev_2165b28d…`) reads three string extras:

| Extra | Use |
|---|---|
| `POST_ID` | Required (the activity finishes without it). Sent as `id` to `/episodes`, `/stream`, … |
| `POST_TITLE` | Toolbar title; defaults to `""`. |
| `USER_TOKEN` | Optional. Trimmed; blank becomes null. **Persisted** in DataStore and sent as `token` on every `/episodes` call (`z30.a`, `ev_95e4787e…`). |

So AniLab (or any caller) starts KYOTO with an explicit intent to
`com.kyotoplayer/.ui.screens.EpisodesActivity` carrying the AniLab post id, the title and the
user's AniLab token.

Picking an episode and server builds a `PlayerSource.Online(postID, title, episode, servers,
server)` and starts `PlayerActivity` (`EpisodesActivity.a`, `ev_631d283c…`).

---

## 4. Request signing (`l8` interceptor)

Observed in `l8.a` (`ev_54564a2b…`) and `l8.b` (`ev_8c9a81e7…`). This applies only to requests
whose host equals `api.kyotoplayer.com`.

### 4.1 Headers on every API call

| Header | Value |
|---|---|
| `Accept` | `application/json` |
| `os-version` | `Build.VERSION.SDK_INT` |
| `app-id` | `com.kyotoplayer` |
| `app-version` | `130` (hard-coded) |
| `device-model` | `Build.MANUFACTURER + " " + Build.MODEL`, printable ASCII only (`m8`, `ev_7bc23242…`) |

### 4.2 Signature headers (every path except `/update`)

| Header | Value |
|---|---|
| `X-Kyoto-Ts` | `now_seconds + server_clock_offset` |
| `X-Kyoto-Nonce` | 16 random bytes (`SecureRandom`), base64-encoded, trailing `=` stripped |
| `X-Kyoto-Sig` | `NativeSigner.sign(canonical)`, or the literal `unavailable` if the native library failed to load or threw |
| `X-Kyoto-Cert` | `NativeSigner.getCertificate()`; omitted when null. **New in 1.3.0** |

Canonical string (observed), joined with `\n`:

```
METHOD            (upper-case, e.g. POST)
encodedPath       (e.g. /episodes; query string not included)
sha256(body)      (hex of SHA-256 over the raw request body bytes)
X-Kyoto-Ts
X-Kyoto-Nonce
130               (app version code)
```

*Inferred:* the nonce uses standard base64 rather than base64url, and the body hash is lowercase
hex. Both are Okio `ByteString` calls behind R8 names (`.b()` / `.f()`); the exact variant was not
confirmed.

### 4.3 Server-clock sync

- After each signed call, the `Date` response header is parsed (`EEE, dd MMM yyyy HH:mm:ss zzz`,
  GMT), and `offset = serverTime − localTime` is kept in an in-memory `AtomicLong`.
- If the new offset differs from the persisted one (DataStore key `fc.i`) by 60 s or more, it is
  written back through callback `m`.
- If the response is **401** and the offset moved by 2 s or more, the request is re-signed with the
  new offset and retried **once**.

So the server rejects stale or skewed timestamps with 401. Its exact tolerance is unknown.

### 4.4 Native signer (`libkyoto.so`)

`com.kyotoplayer.security.NativeSigner` (`ev_c939b5eb…`): its static initializer calls
`System.loadLibrary("kyoto")` and records success in `loaded` (`ev_5dda3c66…`). `sign()` returns
null if the library is not loaded or the native call throws (`ev_03440da6…`). The certificate is a
lazy value from `nativeCertificate()`.

Static scan of `libkyoto.so` (observed):

- The only export is `JNI_OnLoad`. Natives are registered for `com/kyotoplayer/security/NativeSigner`:
  `nativeSign (Ljava/lang/String;)Ljava/lang/String;` and `nativeCertificate ()Ljava/lang/String;`.
- Its imports are libc only (`fopen`, `fread`, `__pread_chk`, `fstat`, `syscall`,
  `__system_property_get`, …). **It links no crypto library**, so any hashing/MAC is implemented
  inside the library.
- Strings include `/proc/self/maps`, `/proc/self/cmdline`, `/base.apk`, `ro.arch`,
  `ro.build.version.sdk`, `exynos9810` and `0123456789abcdef`.

*Inferred:* the library finds its own `base.apk` through `/proc/self/maps` and reads it. That fits
deriving the key or the `X-Kyoto-Cert` value from the APK and its signing block, as an
anti-repackaging measure. The signature is emitted as hex.

**Unknown:** the signing algorithm, the key, and the content of `X-Kyoto-Cert`. Native
decompilation was not possible on this host: REA's Ghidra provider isn't configured, and its
Windows profile accepts PE files only. See [§10](#10-open-questions--next-steps).

1.2.9 → 1.3.0: the library is a different build (SHA-256 `ad7ce918…` → `b54a2c30…`). The only
string-level change is the added `nativeCertificate` JNI method and its `()Ljava/lang/String;`
signature.

---

## 5. API

Base URL `https://api.kyotoplayer.com/`. The interface is `j8`, with annotations read from the
DEX (observed). R8 renamed the Retrofit annotations; their identities are inferred from Retrofit's
rules (form encoding requires a body method): `p02` = `@POST`, `cz0` = `@FormUrlEncoded`,
`su0` = `@Field`, `uu0` = `@FieldMap`. All bodies are `application/x-www-form-urlencoded` and all
are signed, except `/update`.

| Method / path | Form fields | Response model | Caller |
|---|---|---|---|
| `POST /episodes` | `id` (post id), `token` (stored USER_TOKEN, may be absent) | `EpisodesResponse` | `z30.a` (cached per post id) |
| `POST /servers` | `id` (post id), `episode` (episode id) | `ServersResponse` | `z30.e`, used when an episode has no inline servers |
| `POST /stream` | `id` (post id), `server` (server id) | `StreamResponse` | `z30.f`, called from player `b52.l` and downloads `tk0.e` |
| `POST /player` | `embed` (the `link` from `/stream`) | `PlayerConfig` | `z30.b`, called from player `db0.l` and downloads `tk0.e` |
| `POST /seasons` | `id` | `SeasonsResponse` | `z30.c`; the player uses it for previous/next season (`f52.g`) |
| `POST /series` | `ids` (comma-joined ids) | `SeriesListResponse` | `z30.d` (saved-series metadata refresh) |
| `POST /log` | field map (§8) | none (`Response<Unit>`) | `ck1.b` → `hv.l` |
| `POST /update` | none; not form-encoded, **not signed** | `UpdateInfo` | `v43.a` |

### 5.1 JSON models

Gson maps field names directly; there is no `@SerializedName` on any model.

```text
EpisodesResponse { list: Episode[], adsEnabled: bool?, allowDownload: bool?, batchLimit: int? }
Episode          { id, name, number: string, filler: bool, servers: Server[]? }
ServersResponse  { list: Server[] }
Server           { id, name, lang }            // name is often prefixed with lang; UI strips it (PlayerActivity.O)
StreamResponse   { link: string, subtitles: Subtitle[], intro: Skip?, outro: Skip? }
Subtitle         { file, label, lang, default: bool }
Skip             { start: int, end: int }      // skip-intro / skip-outro marks
PlayerConfig     { allowDownload: bool, rewardAdSeconds: long?, videoHeaders: [[name, value], …] }
SeasonsResponse  { list: SeasonItem[] }
SeasonItem       { id, title, poster, type, premiered, duration, score, number: int, episodes: int, current: bool }
SeriesListResponse { list: SeriesInfo[] }
SeriesInfo       { id, title, poster }
UpdateInfo       { update: "force" | "optional" | other, version: int? }
```

Client-side handling (observed in `z30`):

- `/episodes`: keeps only "complete" episodes and servers; persists `adsEnabled`; `batchLimit`
  caps how many episodes can be multi-selected for download (`EpisodesActivity.E`); downloads
  stay allowed unless `allowDownload == false`.
- `/stream`: throws "No stream link" if `link` is blank. Subtitle labels are rewritten internally
  to `"<index>##<label>"`.
- `/player`: `rewardAdSeconds` is persisted (**new in 1.3.0**). `videoHeaders` becomes a header map.
- `/update`: `"force"` → forced update, `"optional"` → optional, anything else → none (`v43.b`).

---

## 6. Playback pipeline

```
EpisodesActivity ──(PlayerSource.Online)──▶ PlayerActivity / f52 (PlayerViewModel)
   1. POST /servers   (only if the episode carried no servers)
   2. POST /stream    id=<post>, server=<server>  → link, subtitles, intro/outro
   3. POST /player    embed=<link>                → videoHeaders, allowDownload, rewardAdSeconds
   4. ExoPlayer plays <link> over OkHttp with videoHeaders applied
```

Media HTTP stack (`il0`, `et2`, lambda `f4` cases 26–28; observed `ev_6cbcbfb0…`, `ev_64d4c177…`,
`ev_7af292a7…`):

- **Data source:** media3 `OkHttpDataSource.Factory`. Its **User-Agent is
  `System.getProperty("http.agent")`** (the stock Dalvik UA), not `okhttp/4.12.0`.
  Default request properties come from `/player`'s `videoHeaders` (`il0.h`).
- **DNS (new in 1.3.0):** a fallback chain tried in order. The first resolver that doesn't throw
  `UnknownHostException` wins (`gu0.a`, `ev_2d986064…`):
  1. system DNS
  2. DNS-over-HTTPS `https://cloudflare-dns.com/dns-query`, bootstrap `1.1.1.1`, `1.0.0.1`
  3. DNS-over-HTTPS `https://dns.google/dns-query`, bootstrap `8.8.8.8`, `8.8.4.4`
- **Timeouts and transport:** connect and read 8 s on the base media client. HTTP/1.1 only
  (`h2` removed). The dispatcher is configured with 12, which is inferred to be the per-host
  request limit.
- New network-related strings in 1.3.0 (`wifi`, `cellular`, `ethernet`, `NXDOMAIN`, `SERVFAIL`,
  `private hosts not resolved`, `response size exceeds limit (65536 bytes)`) belong to the
  DoH/OkHttp stack and connectivity reporting.

---

## 7. Downloads

- media3 `DownloadManager` and `DownloadService`. Files go to `getExternalFilesDir(null)`, falling
  back to `getFilesDir()` (`il0.d`).
- Before downloading, `tk0.e` (`ev_27d4adc4…`) calls `/stream` then `/player`. It throws
  `DownloadsOffException("Downloads are off")` when the server disallows downloads, and installs
  `videoHeaders` on the shared data source.
- `MyDownload` keeps `postID`, `serverID`, `mediaID`, `playbackID`, `quality`, `subtitles`,
  `intro`/`outro`, and a `plan` state (`PLAN_WAITING` / `PLAN_PAUSED` / `PLAN_FAILED`). Expired
  links can be renewed (`canRenewLink`).
- Subtitle downloads are tracked as separate items with a `-sub` suffix.
- Batch download offers audio-language and quality pickers (`batch_audio`, `batch_quality`).

---

## 8. Telemetry (`/log`)

`ck1.a` (`ev_8cb1d3d1…`) reports download failures. A report is sent **once per
(stage, mediaID, error-kind)**, only for renewable downloads, and is skipped for common
network/HTTP/`DownloadsOffException` causes. The form map contains:

`kind=download`, `error`, `message`, `cause` (chain joined with ` <- `), `id` (post id), `server`,
`link`, `url` (the failing media URL), `http_status`, `stage`, `quality`, `progress` (%), `bytes`,
`renewed`. Each value is truncated to 4,000 chars and empty values are dropped (`ck1.b`).

In addition, Firebase Analytics and Crashlytics are enabled at startup.

---

## 9. Protections and monetization

| Mechanism | Notes |
|---|---|
| PairIP | `com.pairip.application.Application` wraps the app. `com.pairip.licensecheck.*` (LicenseClient, LicenseActivity, TrialClient) is Google Play's automatic integrity and licensing check. Sideloaded or re-signed copies are expected to hit the license flow. |
| R8 full-mode obfuscation | All non-model classes renamed. Retrofit and DI wiring is reachable only through the lambda switch classes `hb`, `f4`, `k8`, `db0`, `hv`. |
| Native request signing | §4. The key lives in the native code; `X-Kyoto-Cert` is new in 1.3.0. |
| Server clock binding | Timestamped signatures plus a 401 retry (§4.3). |
| Ads | AdMob behind UMP consent. The server toggles ads per title (`adsEnabled`). 1.3.0 adds `rewardAdSeconds` from `/player` (**unknown:** how it gates playback). |

---

## 10. Open questions / next steps

| Question | Status | What would close it |
|---|---|---|
| `nativeSign` algorithm and key | **Unknown** | Configure Ghidra 12.1.x (`GHIDRA_INSTALL_DIR`) on Linux/macOS, or an IDA MCP provider, and decompile `JNI_OnLoad` → registered `nativeSign`. |
| `X-Kyoto-Cert` content | **Unknown** (inferred to come from `base.apk`) | Same as above, for `nativeCertificate`. |
| base64 vs base64url nonce; hex case | Inferred | Decompile Okio `ByteString` methods `b`/`f` (R8 class behind `w07.E`). |
| How `rewardAdSeconds` is enforced | Unknown | Trace readers of the DataStore key written by `z30.b` (`vb` setter). |
| Does `app.kyotoplayer.com/api/v4/post` still answer? | **Not tested** (no server requests were made) | A single manual request from a normal network. |
| `network_security_config` | Not decoded | `decode_android_resources` (needs apktool). |
| `PlayerSource.Online/Offline/Link` fields | Engine returned no member list | Read the classes' DEX field tables directly. |

---

## 11. 1.2.9 → 1.3.0 changes

| Area | 1.2.9 | 1.3.0 |
|---|---|---|
| API base / signing | `api.kyotoplayer.com`, `X-Kyoto-Ts/Nonce/Sig` | Same, **plus `X-Kyoto-Cert`** |
| Native lib | `nativeSign` | `nativeSign` + **`nativeCertificate`** |
| DNS for media | system | **system → Cloudflare DoH → Google DoH** |
| `/player` response | `allowDownload`, `videoHeaders` | **+ `rewardAdSeconds`** |
| Media data source | — | media3 OkHttp extension (`media3.datasource.okhttp` new) |
| Hand-off extras | `POST_ID`, `POST_TITLE`, `USER_TOKEN` | unchanged |

Source: DEX string-set diff plus the native string diff. The 1.2.9 interceptor was not
re-decompiled, so the 1.2.9 column is string-level evidence only.

---

## 12. What this means for KintounTV

- KintounTV's stream chain (`desktop/stream.go`, `stream.mjs`,
  `android/src/app/kintountv/player/LocalServer.java`) calls the **1.2.6 era endpoint**
  `GET https://app.kyotoplayer.com/api/v4/post?id=…` with `User-Agent: okhttp/4.12.0`.
  **KYOTO 1.3.0 no longer references that host or path.** It uses the signed `POST` API on
  `api.kyotoplayer.com` instead.
  - Whether the legacy endpoint is still served was **not checked**. If streaming breaks, check it
    first.
  - The new API cannot be called without reproducing the native signature (`X-Kyoto-Sig`, and in
    1.3.0 `X-Kyoto-Cert`), which is still unknown.
- 1.3.0 media fetches send the Dalvik `http.agent` UA plus server-provided `videoHeaders`. If CDN
  links start rejecting KintounTV's relay, compare those headers first.
- The handing-off contract (`EpisodesActivity` + `POST_ID`/`POST_TITLE`/`USER_TOKEN`) is
  unchanged, so launching the external KYOTO app from AniLab-style flows still matches 1.3.0.

---

## Appendix: artifacts and evidence

**Pulled APK set (SHA-256):**

- `base.apk` 10,054,385 B: `5d5b8db93365102c055fbde50d4fb61fe91bae50f6c4a2448d0e62d5a252407e`
- `split_config.arm64_v8a.apk` 274,743 B: `e49fcdbd1f9cda300c371219884827343c0b66ea4c470390aed960848415fa02`
- `split_config.en.apk` 57,554 B: `2c87dc54fe651cbb85fb1b3a14d1938539ecc81181811cef6d50803e7c0136fc`
- `libkyoto.so` (1.3.0): `b54a2c3097257ee55687c3d00a57c4c16b8f54f7bc3ae2f4bb9739214aeb8df0`
- `libkyoto.so` (1.2.9, comparison): `ad7ce91825293b7f11ca5b99acf5b3b078f2e4621033718dfd5610509599bab8`

**REA evidence (1.3.0 `base.apk`, JADX 0.7.1):**

| Subject | Evidence |
|---|---|
| Package / manifest | `ev_c4647cdd9b312f0cd566818445fca8d2977957756b431d6693bd1842616d7eae` |
| `MainApp.onCreate` | `ev_812928b5ad8396d56f4e80b6937c057b62eca4e049a73d08605b4bd0faac3001` |
| DI `ib.<init>` / `hb.b` | `ev_6decc9a4be6ae0a2e5ac33ceec0646ce8738a8b96426d3d08475848e5fa00c35` / `ev_74fedac6973f2548b4126d79cb9a7be6355b5b3a8b162fe3051601208674f62c` |
| API interface `j8` (members) | `ev_47872318b291aaa46c97a672ebcadd410501c513b271cee2360da2f036f07d81` |
| Interceptor `l8` class / `<init>` / `a` / `b` | `ev_ed5ff04c4bfcb9c981ea80075cd80fea8511e8c683e15f041c71c07bb70b5358` / `ev_4f99c8fc04a0c96e4c28d40b8d7620647085b568f8fc94d65c0f782d88bee1b2` / `ev_54564a2b890fb1f0feb691228c6f481607eeeccc62a15488fcb0d5ef8626eca7` / `ev_8c9a81e7eb5d16d0dff08ba0f706d4e14f067f2a54d484de93c94fd946d46e13` |
| `NativeSigner` class / `<clinit>` / `sign` / refs | `ev_c939b5eb7f470893ddcbc6613c02353c127cee56955ae7199ce342f5f551bb54` / `ev_5dda3c664bad28aa975c45f530f7ddf35406f83d03f64e59b6728f207d4932c5` / `ev_03440da6bafa6eed710d0ed4e8bbb892d3895c79ae46759c2f736fdd94cc83be` / `ev_ec77a8908749fef6b03199ee807bd38bf98816e62fd84b73ba335e374fd02ef0` |
| Lambda switch `f4.b` (cert, DoH, media client) | `ev_7af292a71514cd3e43a2593ae6d27309d77d873cc07b178233512bd77e9d3b2a` |
| `m8` device model | `ev_7bc23242d9f03a118628edfcfba20fab807d51b90dfed533eb6e2b67b928a0a4` |
| Repository `z30` a/b/c/d/e/f | `ev_95e4787ef3f615ea5336861acc6f8787cc819a064be1d832ec45cb9e0306fd4f`, `ev_93d12abecc9b97abb5b4a301af2caed63d46e6d32102d2bac8a8d09aaee5f123`, `ev_a292f3cd49bcdc74b96e2324bd9441c5c5d8ebe5833cd34a41ec1263480318e8`, `ev_19fcdccdf76610f1d2341600de4dd68154b4b39471f7529c353e2694f650140f`, `ev_20e544956da2aa6d6e11a874ddef1a114d62b19c80fbc191d348ff872d61f575`, `ev_a05447e918319af6fc0ac06ef66310cc72d835bc5f1327a128bfc744c62bcadb` |
| Callers of `/stream`, `/player` | `ev_961adcdab56efbb8983217e48baf02e38e72a5692e356170ece9f904751ea65a`, `ev_7a85d696a4b91b6020c761e7b2823e04e8b769daefa66030fb7ca0435f5e8983` |
| Update `v43.b` | `ev_e6b6c90ff14dd9beae3f4f0f98267c0a6d213aa39139f570c72a0963e3a0a3bf` |
| `EpisodesActivity.onCreate` / `.a` / `.E` | `ev_2165b28d075905218d3a0ca69c9090fc135463a5812c883d3e574c4bbfa4b07d` / `ev_631d283c64c80b719514b18aa1fc02a51fe24c1054a682272ab17eaf8d7e59d2` / `ev_d1e68364b0957b3ac8ec4b3ff4cfe8b85cfaa8dd154011077851f9b3d3c864ad` |
| Player VM `f52` / `f52.f` / `PlayerConfig.videoHeaders` | `ev_80663fa6396f6470d1ee9a18693dfbcc418104ad44aa48c16b6c621d07f0b4f2` / `ev_a8fc3a26c53936a3ee4a0030061f68b17cf31f815d6cff481856dae6bd58026e` / `ev_466352c2c46d65c3a71be1372c18cf470b020dd29ccaf2817f055384d0f7771f` |
| Player calls `b52.l` / `db0.l` | `ev_f11d21de4b0446d1933379ad243a6fd71ce491032b057e7759b7ac6aaef1e2a1` / `ev_e8e9f497be2ed7fb2fde5e6896c78c6404f8d9aed4022ca08ea43da7ba0b5301` |
| Downloads `tk0.e`, storage `il0.d` | `ev_27d4adc467c80e2373bd142c99071f71296469a7e0c73734254b8ab5bd49cec7`, `ev_368548dc36415e55ad92d71f1a71bdeed306e2622a65869fdd74f7948a17425d` |
| Media source `il0.g` / `il0.h` | `ev_6cbcbfb062632724b87bc3c408f0fd2c9095e93ee887ea258e5f34fa6d63c622` / `ev_3557a17ad2b6fe1d4fbe4c098de978c2cbc67c87ffea90bad5096d8b84d7199c` |
| DoH builder `et2.a` / DNS chain `gu0.a` | `ev_64d4c17368cbdcf0774f08f86498597740b68e24c7ac9a2d99a6dad65a4e6059` / `ev_2d986064284737139d5d0577db9ef52089aea4956daf83ee9d8d47e83e7db8fe` |
| Telemetry `ck1.a` / `ck1.b` / `hv.l` | `ev_8cb1d3d1c0c6fe6adfafa7f02a21a446e786d760034b07845691a36a71c9c1c1` / `ev_255ad6377e206b2ae078d5babd3e6864aaca0b020b7f554ae483ab56acb3c45f` / `ev_7a3dcb9e1b90a8e64670b2b7d4469ba90b03b9b5d34fa0522b787d4860ee2ec3` |

Retrofit annotations, model field tables and the native scan were produced by small read-only
parsers (DEX annotation directory, DEX string table, ELF dynsym/rodata), not by REA. They are
observations of the same artifacts but carry no REA evidence IDs.
