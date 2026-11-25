# iPad access today

Research ticket for the native iOS app map: how iPad access on `main` works end to end, and which parts a native app could reuse. Facts only. Every claim cites `file:line` at `origin/main` commit `e27d63a1`. One exception: the tldraw licence behaviour is cited from the installed `@tldraw/editor` 5.4.2 package. Note that the local `main` ref in this checkout was stale (`5c2c167e`), so these citations are against `origin/main`.

## 1. Pieces at a glance

| Layer | Files |
| --- | --- |
| Pure rules (domain) | `packages/domain/src/ipad/{access,device,follow,leaf,license,pairing}.ts` |
| Wire schemas (contracts) | `packages/contracts/src/ipad.ts`, RPC entries in `packages/contracts/src/rpc.ts:85-115`, group at `rpc.ts:329` |
| Engine service | `packages/engine/src/ipad/layer.ts` (the `IpadAccess` service), `listener.ts`, `certificates.ts`, `deviceStore.ts`, `profile.ts`, `pairPage.ts`, `presence.ts`, `localName.ts`, `deviceSockets.ts` |
| Web, Mac side | `packages/web/src/settings/IpadAccess.tsx`, `settings/ipadAvailability.ts`, `settings/SettingsDialog.tsx` |
| Web, device side | `packages/web/src/deviceMode.ts`, `project/deviceTabs.ts`, `canvas/longPressMenu.ts`, plus `isDeviceClient()`/`useIsDevice()` gates |
| Tests | engine: `packages/engine/test/ipad{Certificates,Devices,Listener,Settings}.test.ts`; browser: `packages/web/test/ipad*.spec.ts` (Copy, Device, DeviceArtifacts, DeviceControls, DeviceTabs, Reconnect, Settings, Touch, TwoClients) |

## 2. Turning it on and availability

- Settings: `IPAD_ACCESS` (only the value `on` is accepted) and `IPAD_PORT` (1024 to 65535) live in the engine's `.env` settings (`packages/domain/src/settingsPatch.ts:70-77`, `packages/domain/src/settings.ts:67-68`). The default port is 18790 (`settings.ts:17`, `readIpadPort` at `settings.ts:101-108`).
- `availability()` requires all four of these: platform `darwin`, engine hosted (`UNFRAMED_CLIENT_DIST` set, `packages/engine/src/config.ts:39-40,90`), a local name, and the tldraw licence hosts covering that name (`packages/domain/src/ipad/access.ts:10-21`).
- The engine cannot read the licence key, because the key is compiled into the web bundle (`packages/web/src/license.ts:3-10`). So the Mac's web client computes availability itself and reports it back with `ipad.setAvailability` (`packages/web/src/settings/ipadAvailability.ts:6-17`). The web does this on Mac clients only (`packages/web/src/App.tsx:74-82`). The engine starts with `available = false` outside tests (`packages/engine/src/ipad/layer.ts:53`), and `apply` only starts the listener when `ipadAccess && available && localName` (`layer.ts:127-146`).
- `settings.update` re-runs `ipad.apply` (`packages/engine/src/rpc/handlers.ts:98`).
- The Settings "iPad" section appears only when availability holds and the client is not a device (`packages/web/src/settings/SettingsDialog.tsx:132-133,683,700-709`). `IpadAccess.tsx` renders nothing otherwise (`IpadAccess.tsx:197-198,244`).

## 3. Pairing and per-request authentication

### 3.1 Certificates (TLS trust)

- `CertificateStore` keeps a local CA and a leaf under `<dataDir>/ipad/` (`packages/engine/src/paths.ts:48`; files `ca.pem`, `ca-key.pem`, `leaf.pem`, `leaf-key.pem` at `packages/engine/src/ipad/certificates.ts:69-83`). The directory is created with mode 0700 (`certificates.ts:86`).
- The CA is ECDSA P-256, valid 3650 days, `CN=Unframed local CA (<localName>)`, pathLen 0 (`certificates.ts:14-17,110-127`).
- The leaf is valid 397 days. Its only SAN is the one DNS name, `localName` (`certificates.ts:18,143-173`). It has serverAuth EKU (`certificates.ts:15,162`).
- Renewal: `leafNeedsRenewal` is true when the SAN differs from the current local name, or when fewer than 30 days remain (`packages/domain/src/ipad/leaf.ts:1-11`). The engine checks every 24 h and hot-swaps the leaf with `server.setSecureContext` (`layer.ts:18,73-90,122`; `listener.ts:234-237`).
- The leaf therefore names exactly one host. A request that reaches the listener under any other name (for example `mac.tailnet.ts.net`) gets a certificate whose SAN does not match.

### 3.2 Profile export

- `ipad.exportProfile` writes `<dataDir>/ipad/Unframed-<localName>.mobileconfig` and reveals it in Finder (`packages/engine/src/ipad/profile.ts:6-10`, `layer.ts:203-213`, `handlers.ts:95`).
- The profile is one `com.apple.security.root` payload carrying the CA (`profile.ts:12-56`). The user AirDrops it to the iPad, installs it, then turns on full trust in Certificate Trust Settings (`packages/web/src/settings/IpadAccess.tsx:30-34`).

### 3.3 Pairing code to device token

1. On the Mac, `ipad.pairStart` (allowed only while the listener runs) makes a 6-digit code with `crypto.randomInt` (`deviceStore.ts:53-57`) and answers `{code, url: https://<localName>:<port>/pair?code=…, expiresAt}` (`layer.ts:181-190`). The Mac shows the URL as a QR code and polls `ipad.devices` every second until a new device appears (`IpadAccess.tsx:61-112`).
2. The code lasts 5 minutes. Five wrong tries lock it. A correct try clears it (`packages/domain/src/ipad/pairing.ts:1-45`).
3. The iPad opens `GET /pair`, a server-rendered HTML form (`packages/engine/src/ipad/pairPage.ts`, `listener.ts:141-144`). The form POSTs `code` to `/api/ipad/pair`, form-encoded or JSON (`listener.ts:80-91,145-148`). The body limit is 4096 bytes (`listener.ts:66-78`).
4. On success the engine makes a 32-byte random hex token and stores only its SHA-256, with a UUID id, a name derived from the User-Agent ("iPad (25 Nov 2026)"), `pairedAt` and `lastSeenAt`, in `<dataDir>/ipad-devices.json` (`deviceStore.ts:63-85`, `packages/domain/src/ipad/device.ts:3-6`, `paths.ts:50`).
5. The response is `303 Location: /` with `Set-Cookie: unframed_device=<token>; HttpOnly; Secure; SameSite=Strict; Path=/; Max-Age=34560000` (400 days) (`listener.ts:15-16,119-132`).

### 3.4 Every request and upgrade

In order, inside `startIpadListener` (`packages/engine/src/ipad/listener.ts`):

1. **TCP accept filter**: a connection is destroyed unless both remote and local addresses pass `isPrivateAddress`, which accepts IPv4 10/8, 172.16/12 and 192.168/16 only (`listener.ts:108-109,186-188`; `access.ts:23-33`). Tests accept loopback instead (`listener.ts:48,108-109`, `layer.ts:99`).
2. **Host/Origin guard** (`deviceGuard`): `Host` must equal `<localName>:<port>` exactly. `Origin`, when present, must equal `https://<localName>:<port>`. Otherwise the answer is 403 (`access.ts:35-49`, `listener.ts:111-112,135-139,191-195`).
3. `/pair` and `/api/ipad/pair` are open past the guard (`listener.ts:141-148`).
4. **Cookie auth**: the `unframed_device` cookie is resolved against the stored hashes with `timingSafeEqual` (`listener.ts:114-117`, `deviceStore.ts:87-95`). Without a valid device, a navigation is redirected 303 to `/pair` and anything else gets 401 "Pair this device…" (`listener.ts:149-158`). The only unauthenticated paths are `/manifest.webmanifest`, `/apple-touch-icon.png` and `/favicon.ico` (`listener.ts:21`).
5. `touch` updates `lastSeenAt`, written at most once per minute (`deviceStore.ts:8,101-108`).
6. Upgrades need the cookie too. The device id is tagged on the request object (`listener.ts:196-202`, `deviceSockets.ts:5-13`).
7. **Method restrictions**: the RPC socket refuses Mac-only methods from device sockets with `mac_only` (`packages/engine/src/rpc/sockets.ts:140-148`). The list is `files.reveal`, `files.path`, `settings.pickFolder`, `oauth.*`, `agentConnections.create/revoke`, every `ipad.*` except `ipad.status`, `settings.update` touching `ipadAccess`/`ipadPort`, and `preferences.set` on `project.tabs`/`project.active` (`packages/domain/src/ipad/device.ts:8-34`). The engine stamps each request with an `x-unframed-client: device|mac` header, and handlers read it (`sockets.ts:150-154`, `handlers.ts:46`). `server.health` answers `client` (`handlers.ts:89`, schema `packages/contracts/src/settings.ts:31-36`).
8. **Revocation**: `ipad.revoke` deletes the stored hash and closes that device's sockets with code 1008 (`layer.ts:192-202`, `presence.ts:81-84`). An unreadable `ipad-devices.json` refuses every device until one pairs again (`deviceStore.ts:20-36,50,88`).

## 4. What the listener serves, and on which ports

| Listener | Bind | Protocol | Serves | Guard |
| --- | --- | --- | --- | --- |
| API (main engine) | loopback, `PORT` default 8787 (`settings.ts:16`, `engine.ts:179`) | HTTP + WS | `/api/file/…`, `/api/projects/<p>/files` upload, agent and OAuth routes, the built web client (`/`, `/assets/*`, Home Screen files), `/ws` RPC, `/sync/<project>` canvas rooms (`engine.ts:171-177`) | `loopbackGuard` (Host and Origin must be localhost/127.0.0.1/[::1]) (`packages/domain/src/loopbackGuard.ts:1-28`, `http/api.ts:22-58`) |
| iPad | `0.0.0.0:IPAD_PORT` default 18790 (`listener.ts:222`) | HTTPS + WSS, own CA | `/pair`, `/api/ipad/pair`, then a subset of the API routes: `fileRoute`, `upload`, agent attachment routes (`/api/attachments/upload/<sha>`, `/api/attachments/<id>`), and the client route. Upgrades: the same `/ws` and `/sync/<project>` handlers (`engine.ts:185-190`, `packages/engine/src/agent/attachmentStore.ts:17-18`, `canvas/rooms.ts:27,252-263`) | private-IPv4 filter, `deviceGuard`, device cookie (section 3.4) |
| Preview origin | `127.0.0.1` and `::1`, `UNFRAMED_PREVIEW_PORT` default 18787 (`packages/engine/src/http/preview.ts:162-214`, `settings.ts:88-99`) | HTTP | `GET /p/<project>/<file>` artifact files, bridge scripts, live viewer (`preview.ts:33,49-134`) | `loopbackGuard`. CSP `frame-ancestors http://localhost:* http://127.0.0.1:*`, `connect-src 'none'` (`preview.ts:11-12,55`). Not mounted on the iPad listener. |

- The engine does not mount agent routes other than attachments, or OAuth callbacks, on the iPad listener (`engine.ts:175` against `engine.ts:187`).
- The iPad listener has no SPA catch-all: an unknown path is a 404 (`packages/engine/src/http/client.ts:33-37`).
- Presence: every device socket (RPC or canvas room) is tracked. While any is open, a hosted engine sends IPC `{type:"keep-awake", on:true}` to the desktop shell, and `on:false` 30 s after the last one closes (`packages/engine/src/ipad/presence.ts:8,35-89`, `packages/contracts/src/ipc.ts:11`, `apps/desktop/src/main.js:128`). This IPC message is part of the hosting contract.

## 5. How the web client talks to the engine

- **Transport**: Effect's `RpcClient` over one WebSocket at `${ws|wss}://${location.host}/ws`, JSON serialization, reconnecting with `reconnectDelay` backoff (`packages/web/src/rpc/engine.ts:52-53,62-97`). The same code runs on Mac and iPad. Only the scheme changes with the page.
- **Schema location**: `UnframedRpcs` in `packages/contracts/src/rpc.ts:329` (an Effect `RpcGroup` of `Rpc.make` entries using `effect/Schema`). The iPad schemas are in `packages/contracts/src/ipad.ts:1-34`. The server side is a hand-written protocol: a non-JSON frame closes with 1007, a payload that fails decoding answers `bad_request` naming the field, and frames are capped at `MAX_REQUEST_BYTES` (`packages/engine/src/rpc/sockets.ts:22-40,122-138,156-195`). On the wire, a request is Effect's `FromClientEncoded` (`_tag: "Request"`, `id`, `tag`, `payload`, `headers`) and replies are `Exit` messages (`sockets.ts:14,135,146`).
- **Canvas sync**: a separate WS per project at `/sync/<project>?sessionId=…` (`packages/engine/src/canvas/rooms.ts:27,252-263`).
- **Files**: plain HTTP `GET /api/file/<project>/<file>` on the page's own origin, including artifact snapshots (`?snapshot=WxH&mode&kit&v`) (`packages/engine/src/http/files.ts:10,40-44`, `packages/web/src/artifacts/snapshots.ts:35-36`).
- **Device mode**: on boot the web calls `server.health`. `client === "device"` sets device mode and features (`packages/web/src/deviceMode.ts:23-34`). A device then follows the Mac's open tab through `preferences.subscribe` on `project.tabs`, and detaches when the user picks another project locally (`packages/web/src/project/deviceTabs.ts:18-60`, `packages/domain/src/ipad/follow.ts:1-8`). Tab management calls no-op on a device (`packages/web/src/project/activation.ts:108-110,159,215,241,256-280`).
- **Touch**: a 500 ms touch-only long press (10 px slop) dispatches a synthetic `contextmenu` (`packages/web/src/canvas/longPressMenu.ts:3-40`, installed at `canvas/CanvasHost.tsx:173`). The Pencil is excluded (`pointerType !== "touch"`).

### 5.1 Artifact previews and the postMessage bridges

- Artifact iframes are built from `artifactUrl` / `liveViewerUrl`. These always produce `http://<previewHostFor(page hostname)>:<previewPort>/p/<project>/…`, where `previewHostFor` returns `127.0.0.1` when the page is on `localhost` and `localhost` for every other hostname (`packages/domain/src/artifacts/artifactRules.ts:99-116`, `packages/domain/src/artifacts/live.ts:66-75`, `packages/web/src/artifacts/ArtifactFrame.tsx:33-37`). The preview port reaches the web through settings (`canvas/CanvasHost.tsx:125`).
- The canvas posts to the iframe with `targetOrigin = new URL(url).origin` (`ArtifactFrame.tsx:114,136-141`).
- Inside the preview origin, the generated bridges accept messages from `event.source === parent` whose origin is either their own or matches `^http://(localhost|127.0.0.1|[::1])(:port)?$`:
  - dials bridge: `packages/domain/src/artifacts/dials.ts:187,251-258` (messages `unframed:dials`, `:dials:hello`, `:dials:set`, `unframed:wheel`, `unframed:contextmenu`)
  - edit bridge: `packages/domain/src/artifacts/editBridge.ts:84,1023-1033` (`unframed:edit:*`)
  - motion viewer relay: `packages/domain/src/artifacts/viewer.ts:29,160-180` (`unframed:player:*`)
  - the live viewer accepts only its own origin (`live.ts:117,175`).
- **On a device, live previews are off**: `isLive()` returns false for a device client (`packages/web/src/artifacts/state.ts:104-105`). The shape renders a `Still` (the snapshot PNG from `/api/file/...`) or "Select to preview" (`packages/web/src/canvas/shapes/artifact.tsx:63-78,169-175`). The Parameters button is not registered on a device (`packages/web/src/artifacts/ArtifactsHost.tsx:25,44`). Opening an artifact shows "Open this on your Mac to edit or play it." (`packages/web/src/artifacts/editorTabs.ts:15-21`). The browser spec covering this is `packages/web/test/ipadDeviceArtifacts.spec.ts:10`.

## 6. What assumes the local network (and breaks on a `*.ts.net` name)

| Assumption | Where | Effect for a request to `https://<mac>.<tailnet>.ts.net` |
| --- | --- | --- |
| Local name is `scutil --get LocalHostName` + `.local`, lower-cased | `packages/engine/src/ipad/localName.ts:3-12` | The engine never learns a tailnet name. Only `UNFRAMED_TEST_IPAD` overrides it, and that also switches on test behaviour (`config.ts:136`, `layer.ts:47`) |
| Leaf certificate SAN = that one `.local` name | `certificates.ts:163`, `leaf.ts:9` | TLS name mismatch for any other host |
| `deviceGuard` Host must equal `<localName>:<port>`, Origin `https://<localName>:<port>` | `access.ts:35-49` | 403 "Open Unframed at https://….local:18790." |
| `isPrivateAddress` accepts only 10/8, 172.16/12, 192.168/16 IPv4, for both peer and local address | `access.ts:23-33`, `listener.ts:186-188` | Tailscale's CGNAT range (100.64.0.0/10) and its IPv6 ULA are not accepted, so the socket is destroyed before TLS. The listener binds `0.0.0.0` (IPv4 only) (`listener.ts:222`) |
| Availability requires the tldraw licence hosts to cover the local name | `access.ts:19`, `license.ts:35-46` | A key listing only `*.local` (or the Mac's name) does not cover `*.ts.net`. The listener stays off and the Settings section is hidden |
| `licenseHosts` returns `[]` for a key with tldraw's `NATIVE_LICENSE` flag (1<<5) | `packages/domain/src/ipad/license.ts:5,29-30` | With a native licence key, `availability()` is always `host_not_covered` |
| tldraw's own check | `@tldraw/editor` 5.4.2 `lib/license/LicenseManager.mjs:87-98,235-266,387-393` | Any `http:` page, or https on a loopback host, counts as "development". https on another host must be in the key's hosts. For a native licence, each host entry is a regex tested against `location.href`. Otherwise the result is `unlicensed-production` |
| Preview URLs point at `localhost:<previewPort>` from the device's point of view | `artifactRules.ts:99-116` | Points at the iPad itself. Live previews are disabled on devices anyway (section 5.1) |
| Preview origin binds loopback, `loopbackGuard`, CSP `frame-ancestors` localhost only | `preview.ts:11-12,55,178-187` | Not reachable off-machine, and not frameable from a non-localhost page |
| Bridge origin allowlists are loopback only | `dials.ts:187`, `editBridge.ts:84`, `viewer.ts:29` | Messages from an `https://…ts.net` parent are dropped |
| Copy names "home Wi-Fi" and AirDrop + profile install | `IpadAccess.tsx:30-34,269`, `profile.ts:50` | Text only |
| Bonjour / mDNS | none in repo code (no `bonjour`, `mdns`, `dns-sd`, `_http._tcp` matches outside `.reference`) | `.local` resolution relies on macOS's own mDNS responder. The app neither advertises nor browses a service |

The API listener (8787) is loopback-only with `loopbackGuard` (`engine.ts:179`, `loopbackGuard.ts:17-28`), so it cannot be reached from the tailnet directly.

## 7. Feature flag status

- `FEATURES` is `["nodes", "element-editing"]` (`packages/contracts/src/settings.ts:27`). iPad access is **not** a flag. `packages/engine/test/featureFlags.test.ts` and `packages/web/test/featureFlags.spec.ts` contain no iPad cases.
- It is shipped and gated at runtime instead: by macOS + hosted + local name + licence-host coverage (section 2), by the user's `IPAD_ACCESS=on` setting (off by default, `settings.ts:67`), and by pairing.

## 8. Existing tailnet support on `main` (dev only)

- `pnpm dev:share` (`package.json:11`) runs `tailscale status --json` to get `Self.DNSName`, then `tailscale serve --bg --https=<vite port> http://localhost:<vite port>`, and removes the mapping on exit (`scripts/dev.ts:46-86`).
- Vite's dev proxy rewrites an `Origin`/`Host` equal to `UNFRAMED_DEV_SHARE_ORIGIN` to `localhost:<port>` before the engine's `loopbackGuard` sees it (`packages/web/vite.config.ts:12-34`, `packages/domain/src/devShare.ts:9-35`). The engine stays loopback-only.
- This path goes through the Vite dev server and the plain API port, not the iPad listener. The web sees `client: "mac"`, and there is no pairing or cookie. Tailscale's identity is the only gate.

## 9. Open PR #223 (`cursor/remote-preview-share-487a`) and its overlap

State: open, base `main`. `main` is merged in at `39c3b38e`, so `git diff origin/main pr223` shows only the PR's change: 22 files, +727/-59.

What it adds (dev:share only; with both variables unset, behaviour is unchanged per the PR body):

- `scripts/dev.ts` reads the bound preview port from the engine banner line `  preview:  http://127.0.0.1:<port>` (banner at `packages/engine/src/engine.ts:74`). It starts a loopback rewrite proxy (`scripts/shareProxy.ts`, new) and adds a second `tailscale serve --https=<preview port>` mapping.
- `packages/domain/src/devShare.ts` gains `bareOrigin`, `sharePeerOrigins`, `httpsPeerOrigins`, `isTrustedPeerOrigin` (own origin, loopback, or an exact listed https peer), `frameAncestors`, `previewContentSecurityPolicy`, `previewOriginForPage` (undefined on a loopback page) and `previewShareHeaders`.
- Engine: the preview CSP `frame-ancestors` and the generated dials, edit and viewer bridges take the peer list from `UNFRAMED_DEV_SHARE_ORIGIN` (`packages/engine/src/http/preview.ts`, `packages/engine/src/artifacts/artifactStore.ts`). The three bridges replace their inline `LOOPBACK` regex with an injected `trust(origin, own, peers)` function.
- Web: `artifactUrl` / `liveViewerUrl` accept an optional `previewOrigin`. A new `packages/web/src/artifacts/previewOrigin.ts` reads the build-time `__UNFRAMED_PREVIEW_ORIGIN__` (from `UNFRAMED_DEV_SHARE_PREVIEW_ORIGIN` in `vite.config.ts`), or a runtime `globalThis.__UNFRAMED_PREVIEW_ORIGIN__`, and uses it only when the page hostname is not loopback.
- Tests: domain tests for devShare and the bridges, `packages/engine/test/preview.test.ts`, and a browser spec `packages/web/test/devSharePreview.spec.ts`.

Overlap with iPad access:

- Both touch the preview-origin and bridge-trust surface that iPad access leaves alone. iPad access avoids it by disabling live previews on devices (`state.ts:104-105`). PR #223 makes live previews and dials work for a non-loopback page by adding an exact https peer origin to `frame-ancestors` and to the bridge allowlists.
- PR #223 does not modify `packages/engine/src/ipad/*`, `packages/domain/src/ipad/*`, `deviceGuard`, `isPrivateAddress`, `localName.ts` or the iPad listener's routes. Its peer list comes only from `UNFRAMED_DEV_SHARE_ORIGIN`, which the packaged app does not set (PR body).
- `previewOriginForPage` keys off "page hostname is not loopback". An iPad page at `https://<name>.local:18790` would also be non-loopback, but `isLive()` still returns false on a device, so the PR does not change the iPad path.

## 10. Reuse inventory for a native client (facts on coupling)

| Piece | Coupling to web/browser |
| --- | --- |
| RPC contract `UnframedRpcs` (`packages/contracts/src/rpc.ts`) | Effect `RpcGroup` + `effect/Schema`. The wire format is JSON over WS (`FromClientEncoded`/`Exit`). Not exported as JSON Schema or OpenAPI anywhere in the repo |
| Pairing endpoint `POST /api/ipad/pair` | Accepts JSON `{code}` (`listener.ts:80-88`). Answers a 303 + `Set-Cookie`, or a 400 HTML page on failure (`listener.ts:119-132`). The token is delivered only as an HttpOnly cookie |
| Device auth | Cookie `unframed_device` only (`listener.ts:114-117`). No `Authorization` header path |
| `deviceGuard` | Requires `Host` = `<localName>:<port>`. An `Origin` header is optional (`access.ts:42-47`) |
| Device-only policy `allowedForDevice` | Server-side, applies to any socket that came through the iPad listener (`sockets.ts:140-148`) |
| Certificates / profile | The CA is installed as a system root via `.mobileconfig`. The leaf names only the `.local` host |
| Presence / keep-awake | Counts any device WebSocket (`presence.ts:74-79`) |
| Home Screen files | `manifest.webmanifest`, `apple-touch-icon.png` served unauthenticated (`listener.ts:21`, `client.ts:12-15`) |
