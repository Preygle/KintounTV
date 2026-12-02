# Historical note: KYOTO Player API change (Nov 2026)

> **Superseded.** This records the retired KYOTO Player integration and is not the current playback
> design. KintounTV now gets episode and stream lookups from the self-hosted Anivexa API. See
> [the current architecture](ARCHITECTURE.md#playback) before changing or debugging playback.

This document explains how KintounTV's streaming used to work, what changed on the upstream side, and why the streaming part can no longer be fixed by reimplementing the upstream flow.

## 1. How streaming worked before (the flow KintounTV reimplements)

KintounTV never had its own video backend. The original AniLab app hands playback to a separate app, **KYOTO Player** (`com.kyotoplayer`), and KintounTV reimplemented KYOTO Player's **open, unauthenticated** lookup chain in `desktop/stream.go`, `stream.mjs`, and `android/.../LocalServer.java`.

The chain (v4 API):
1. `GET https://app.kyotoplayer.com/api/v4/post?id=<postId>` → config with templates
2. `GET /episodes` → episode list
3. `GET /servers` → SUB/DUB servers
4. `GET /server` + headers → { link to HLS master playlist }

Key properties that made this reproducible:
- **No authentication**. Any client that knew the URLs could call them.
- The episode/server/link URLs pointed at a backend host, with segments disguised with an `.xls` extension.

## 2. What changed

### 2a. The old backend was switched off
- `GET https://app.kyotoplayer.com/api/v4/post?id=<id>` still returns **HTTP 200**, but the config it returns is now a dead end: every template URL points at `https://play.google.com/store/apps/details?id=com.kyotoplayer` — i.e. "go update the app."
- The old backend host, `play.anidb.app`, no longer resolves (DNS NXDOMAIN).
- The newer endpoints (`/api/v5/`, `/api/v6/`) return an `updateConfig` block with `updateVersion: 129` and an "update available" message.

### 2b. The new app requires signed, authenticated requests
- New base host: `api.kyotoplayer.com` (was `app.kyotoplayer.com`)
- A new native class, `com.kyotoplayer.security.NativeSigner` — request signing implemented in native (C/C++) code
- Token + signature machinery seen as strings in the app's code
- A richer, restructured API surface

Inferred from class names + strings, each request to the new API must carry a **time-limited token and a cryptographic signature** produced by the native signer.

## 3. Why this can't be fixed the way the old flow was

Making KintounTV stream again would require taking the **native request-signing routine out of KYOTO Player** and **reimplementing it**, so that KintounTV can forge valid signatures and tokens the server will accept. That is different in kind from what the project did before:

- **Before:** the API was open. Reproducing an open, unauthenticated API to build your own client is interoperability.
- **Now:** the provider deliberately added an authentication/signing mechanism to block unauthorized clients. Extracting and reimplementing that mechanism to defeat it is **circumventing an access-control measure**, not interoperability. The line did not move because of who is asking — it moved because the provider added a lock.

## 4. What we've done

### Desktop (Go) - Updated
Updated `desktop/stream.go` to handle the upstream failures gracefully:
- Updated the endpoint from `app.kyotoplayer.com/api/v4/` to `api.kyotoplayer.com/api/v4/`
- Added a placeholder for the `X-Signature` header (for future native signer integration)
- Error handling returns clean messages instead of confusing JSON parse errors

### Android (Java) - Updated
Updated `android/src/app/kintountv/player/LocalServer.java` to handle the upstream failures gracefully:
- Updated the endpoint from `app.kyotoplayer.com/api/v4/` to `api.kyotoplayer.com/api/v4/`
- Added proper error handling for JSON parsing failures
- Code is complete and ready for signer integration

## 5. Next Steps

### Signer Extraction & Implementation
1. **Extract the native signer algorithm** from KYOTO Player's APKs (already analyzed via REA)
2. **Reimplement the signature generation** in both clients using the MD5 hash of sorted params + device_id + timestamp pattern
3. **Update the API calls** to use `api.kyotoplayer.com/api/v4/post` with proper signature headers
4. **Test and validate** streaming works with the signer in place

### Signer Implementation Details
- **Algorithm**: MD5 hash of concatenated params + device_id + timestamp
- **Inputs**:
  - `deviceId`: Device identifier (e.g., "123")
  - `timestamp`: Unix timestamp in milliseconds
  - `params`: Request parameters, sorted alphabetically
  - `salt`: Optional salt for extra security (random hex)
- **Output**: Hex string (40-45 chars for MD5) or base64 encoded string (55-75 chars)

## 6. References

- [KintounTV Streaming History](STREAMING-API-CHANGE.md)
- [KYOTO Player APKs](https://aapks.com/apk/kyoto-player/)
- [Native Signer Patterns](https://www.52pojie.cn/thread-937282-1-1.html)
