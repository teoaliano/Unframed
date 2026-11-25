# tldraw licence for the iPad app

Question: can a native iPad app (SwiftUI shell, tldraw canvas in a `WKWebView` loaded live from the user's Mac at a Tailscale `*.ts.net` hostname, TestFlight only) run the canvas under Unframed's tldraw licence, and on what terms?

Researched 2026-11-25 against tldraw 5.4.2 (the version `packages/web/package.json:37` pins) and tldraw `main` at commit `f249ba39fc15ad752138cda800855c8972d7b6c6`. The licence key itself was not read.

## Answer in short

- Nothing in tldraw's licence or docs forbids a web view or a native app. tldraw's FAQ says the SDK can be embedded "in a WebView to use it within a native app". The legal question is whether the use is "production" (it is: the app gives functionality to end users) and whether Unframed's hobby licence covers that production use.
- Technically the SDK has no idea it is inside a `WKWebView`. A page loaded from `https://<mac>.<tailnet>.ts.net:<port>` is checked like any browser page: the URL's hostname must match a host in the key. A key bound to Unframed's current hosts will not match a tailnet hostname, so the canvas shows for 5 seconds and then disappears.
- The "native" flag (`32`, `NATIVE_LICENSE`) changes only one thing: each host entry in the key is treated as a regular expression tested against the full page URL, instead of as a hostname. tldraw's own tests use it for custom schemes like `app-bundle://`. It does not remove the watermark and is not a different set of legal terms; tldraw has to mint it.
- One key is compiled into the bundle every user runs. It can only cover each user's own tailnet hostname through a broad pattern (`*.ts.net` as a glob, or a regex like `\.ts\.net` under the native flag), which would match every Tailscale user in the world. Whether tldraw will issue that under a hobby licence is a question only tldraw can answer.
- Under a hobby licence the "made with tldraw" watermark must stay visible on the canvas. The SDK draws it inside the web page, so a `WKWebView` shows it as long as the native shell does not cover the bottom right corner of the canvas.

**Next step:** email sales@tldraw.com before building on this. Ask whether the hobby licence covers a TestFlight iPad app that loads the canvas from each user's own Mac, and whether they will add a pattern covering `*.ts.net` (or mint a native-flag key with a URL regex) to Unframed's key.

## 1. What the licence terms say

### The tldraw licence (default terms)

Source: https://github.com/tldraw/tldraw/blob/f249ba39fc15ad752138cda800855c8972d7b6c6/LICENSE.md (the packages point to it: `@tldraw/editor/LICENSE.md` is a one-line link to this file).

- "Production Environment" means "any production deployment of the Software that operates on servers, cloud platforms, web applications, or where the software is used to provide functionality to end users, customers, or the public" (LICENSE.md:9). A TestFlight app given to testers provides functionality to end users, so it is production.
- The default terms allow only Development Environments: "Not to use the Software in Production Environments" (LICENSE.md:28). Production needs a trial or commercial licence (LICENSE.md:36-42) or, per the website, a hobby licence.
- "Not to disable, change, or interfere with the Software's License Key enforcement" (LICENSE.md:29). This rules out patching `LicenseManager` or faking `window.location` in the web view to pass the check.
- "Not to distribute the Software ... as a standalone product, but only as part of another application" (LICENSE.md:32) and "To include a verbatim copy of this License in any distribution of the Software" (LICENSE.md:33). In this design the iOS binary does not contain tldraw (the Mac serves it), so the iPad app arguably does not distribute it; the Mac app already does.
- "Technical enforcement": the Software includes measures to "detect deployment environments, enforce usage restrictions based on license type, and ensure proper watermark display" (LICENSE.md:50).
- The licence text says nothing about iOS, native apps, app stores or web views.

### The licence page on tldraw.dev

Source: https://tldraw.dev/community/license

- "For non-commercial projects, we also provide a discretionary hobby license."
- "When using the tldraw SDK under a hobby license, the "made with tldraw" watermark must be shown on the canvas."
- "The SDK will work in production only when provided with a valid and active license key." Keys "are validated on the client. You can use them offline. They can be public."
- "When using the tldraw SDK under a commercial or hobby license, no information is sent to tldraw."
- Nothing about native apps, web views, domains or hosts.

### The hobby licence application

Source: https://tldraw.dev/get-a-license/hobby

- The licence "is for personal projects and early experiments": educational work, academic inquiry, experimental builds, concepts "that aren't a business yet". "Non-commercial" is not defined further.
- The form requires a "Project website" and a "Project domain". A hobby key is bound to the domain given there.
- A team member reviews each application. Nothing about native apps.

### FAQ and SDK docs

- https://tldraw.dev/faq: "The SDK works within mobile browsers but you can also embed the SDK in a WebView to use it within a native app." On domains: "We map all relevant domains you plan to host the SDK on to a single license."
- https://tldraw.dev/sdk-features/license-key: "Each key encodes the allowed hosts". "An exact host like `example.com` matches `example.com` and `www.example.com`. A wildcard like `*.example.com` matches any subdomain. Some enterprise licenses allow `*` for any domain." "If you deploy to a domain not covered by your license, the SDK treats it as unlicensed." "Contact sales@tldraw.com to update your allowed domains." Without a valid key in production "the SDK logs errors to the console and, after five seconds, stops rendering the editor."
- https://tldraw.dev/pricing: no terms for native, mobile or desktop apps.

No tldraw.dev page documents native keys, the native flag, or custom schemes. They exist only in source and tests (section 2).

## 2. What the SDK does with the key

All paths below are in `@tldraw/editor@5.4.2` (`node_modules/.pnpm/@tldraw+editor@5.4.2*/node_modules/@tldraw/editor/`). The same logic is on `main`: https://github.com/tldraw/tldraw/blob/f249ba39fc15ad752138cda800855c8972d7b6c6/packages/editor/src/lib/license/LicenseManager.ts (line numbers for `main` are given as `main:N`).

### Key layout and flags

`src/lib/license/LicenseManager.ts:8-39`:

| Flag | Value | Source comment |
| --- | --- | --- |
| `ANNUAL_LICENSE` | 1 | expires after a period, usually 1 year |
| `PERPETUAL_LICENSE` | 2 | never expires up to the max supported version |
| `INTERNAL_LICENSE` | 4 | internal use only |
| `WITH_WATERMARK` | 8 | product is watermarked |
| `EVALUATION_LICENSE` | 16 | evaluation (trial) |
| `NATIVE_LICENSE` | 32 | "the license is for native apps which switches on special-case logic" |
| `FEAT_COLLABORATION` | 64 | collaboration umbrella |
| `FEAT_COMMENTING` | 128 | commenting |

`main` adds `TRACKED` (256) and `FEAT_LIBRARIES` (512) (main:32-34). The key payload is `[id, hosts, flags, expiryDate]` (`LicenseManager.ts:34-39`), signed with ECDSA P-256 and verified locally against a public key in the bundle (`LicenseManager.ts:254-303`). Unframed's `NATIVE_FLAG = 32` in `packages/domain/src/ipad/license.ts:5` is this `NATIVE_LICENSE` bit.

### What the native flag does

It is read in exactly two places:

1. Host matching. In `isDomainValid` (`LicenseManager.ts:388-434`, main:509), after the exact-host and `*` checks:

   ```ts
   // Native license support
   // In this case, `normalizedHost` is actually a protocol, e.g. `app-bundle:`
   if (this.isNativeLicense(licenseInfo)) {
   	return new RegExp(normalizedHostOrUrlRegex).test(window.location.href)
   }
   ```

   (`LicenseManager.ts:409-413`, main:532-533). Each host entry becomes an unanchored regular expression tested against the whole URL. This branch returns before the `*.domain` glob and the VS Code branches, so in a native key glob entries stop working as globs (a `.` in them becomes "any character" in the regex).
2. A reported field `isNativeLicense` (`LicenseManager.ts:369`). Nothing else reads it: the watermark, expiry and grace period are decided by the other flags (`getLicenseState`, `LicenseManager.ts:591-667`).

tldraw's own tests show the intended use (`src/lib/license/LicenseManager.test.ts`): `app-bundle://app/index.html` with host `app-bundle:` passes (413-427); `app-bundle://unique-id-123/index.html` with `^app-bundle://unique-id-123.*` passes (429-443); a key for `app-bundle:` fails at `blah-blundle://app/index.html` (562-576). PR #10968 (merged 2026-10-12) mentions tldraw's own "native desktop key", so tldraw uses this for its own desktop app: https://github.com/tldraw/tldraw/pull/10968.

So the native flag exists for pages loaded from a custom scheme or a local bundle, where there is no real hostname. It is a matching mode, not a licence tier, and it carries no watermark rule of its own.

Unframed's `licenseHosts` returns no hosts for a native key (`packages/domain/src/ipad/license.ts:30`), because its entries are URL patterns, not hostnames. That is consistent with the SDK. A native key would therefore make the existing iPad check in `packages/domain/src/ipad/access.ts:19` answer `host_not_covered` unless that check learns to test the regexes against the URL the way the SDK does.

### Non-matching hosts

If the key is valid but `isDomainValid` is false outside development, the state is `unlicensed-production` (`LicenseManager.ts:617-624`, main:741). `LicenseProvider` renders the editor for `LICENSE_TIMEOUT = 5000` ms, then replaces it with a hidden `<div data-testid="tl-license-expired">` (`src/lib/license/LicenseProvider.tsx:34-76`). The canvas is blank. The same happens when the key is expired past its grace period. Note that `main` cuts the grace period from 30 days to 5 (`GRACE_PERIOD_DAYS`, main:7), which matters for an app that keeps running an old bundle.

### Development detection: localhost, http, custom schemes

`getIsDevelopment` (`LicenseManager.ts:176-196`, main:218) counts a page as development when:

- the protocol is `http:` (any host, including a LAN IP or bare name: tests at `LicenseManager.test.ts:533-545`), or
- the protocol is `https:` and the host is `localhost`, `127.x.x.x` or `::1`, or
- `NODE_ENV` is not `production`, or
- the host ends in `.localhost` and `NODE_ENV` is not `production` (Tauri).

In development the state is `unlicensed` when there is no usable key: the editor keeps working but shows the "Get a license for production" button (`src/lib/license/Watermark.tsx:26`, `39-80`). Serving the iPad over plain `http://` would therefore keep the canvas alive, but under the licence text that is still a Production Environment, and steering into the development path to avoid the check is the kind of interference LICENSE.md:29 forbids. It is not a licensing route.

Custom schemes and `file:` are not development. `tauri://localhost`, `app://tauri.localhost/...` and `app-bundle://localhost/...` are all `isDevelopment: false` in production builds (`LicenseManager.test.ts:541-544`), and an unrelated key at `tauri://localhost` resolves to `unlicensed-production` (`LicenseManager.test.ts:578-600`). A `file:` or custom-scheme page has an empty or opaque hostname, so only a native-flag key with a URL regex (or the `*` enterprise host) can license it. `main` adds `getOriginLocation` so a `blob:` document uses its creator's origin while "Opaque origins ('null': custom schemes, file:, about:) keep using the location" (main:233-241).

### A tailnet hostname

In a `WKWebView` loaded from `https://<mac>.<tailnet>.ts.net:<port>/`, `window.location.hostname` is `<mac>.<tailnet>.ts.net` and the protocol is `https:`, so the SDK runs the ordinary host check. The port is ignored (`hostname`, not `host`). Ways a key could match:

| Key host entry | Covers | Problem |
| --- | --- | --- |
| `<mac>.<tailnet>.ts.net` | one Mac | each user's hostname differs; one bundled key cannot list them all |
| `*.<tailnet>.ts.net` | one tailnet | same, per user |
| `*.ts.net` (glob, non-native key) | every Tailscale user | tldraw would be licensing all of `ts.net`; the key is public in the bundle |
| `^https://[^/]+\.ts\.net(:\d+)?/` (native key) | every Tailscale user | same breadth; native mode turns off globs for every other entry in that key |
| `*` | everything | "Some enterprise licenses" only |

The glob is `entry.replace('.', '\\.').replace('*', '.*?') + '$'` tested against the hostname and `www.` + hostname (`LicenseManager.ts:416-421`). Unframed's `hostCovered` mirrors this (`packages/domain/src/ipad/license.ts:35-45`).

Per-user keys (one key per Mac, minted for that user's tailnet hostname) would match precisely, but the key comes from a build-time variable (`packages/web/vite.config.ts:92`), tldraw mints keys by hand, and nothing in tldraw's docs offers per-end-user keys for a hobby licence. The licence page's line that "you and your downstream users will require their own ... license" is about open-source projects that bundle tldraw, which would mean each user applying to tldraw themselves.

## 3. The watermark inside a web view

- Requirement: under a hobby licence "the "made with tldraw" watermark must be shown on the canvas" (https://tldraw.dev/community/license). The key carries `WITH_WATERMARK` (8), and the state `licensed-with-watermark` draws it (`LicenseManager.ts:662-664`, `Watermark.tsx:26`).
- The SDK's stylesheet states the condition: "By using this library, you agree to preserve the watermark's behavior, keeping it visible, unobscured, and available to user-interaction" (`Watermark.tsx:137-145`, main `Watermark.tsx:141`).
- Placement: absolutely positioned in the canvas, bottom right, offset by `env(safe-area-inset-bottom)` and `env(safe-area-inset-right)` (`Watermark.tsx:147-163`). Below 700 px of viewport width it collapses to an 8 px tab on the right edge (`Watermark.tsx:20-22`, `182-192`). Tapping it opens https://tldraw.dev through `runtime.openWindow`.

For the iPad shell this means:

1. Native SwiftUI chrome (toolbars, overlays, a home indicator area) must not cover the bottom right of the web view's canvas. If the web view extends under the safe area, `viewport-fit=cover` is needed for `env(safe-area-inset-*)` to be non-zero; otherwise keep the web view inside the safe area.
2. In Split View or Slide Over the width can drop below 700 px and the watermark becomes the edge tab, which is the SDK's own behaviour and still counts as shown.
3. The tap opens a new window. `WKWebView` ignores `window.open` unless the app implements `WKUIDelegate.webView(_:createWebViewWith:...)`; the shell should hand that URL to Safari so the watermark stays "available to user-interaction".
4. No CSS injection, user scripts or content rules in the web view may hide `.tl-watermark_SEE-LICENSE`.

## 4. What stays uncertain

- Whether Unframed qualifies for a hobby licence at all once it ships an iOS app; the hobby page says "personal projects and early experiments" and "aren't a business yet". Only tldraw can rule.
- Whether tldraw will cover a hostname pattern as broad as `*.ts.net`, or prefers a native-flag regex, or neither. Nothing public says.
- Whether TestFlight distribution changes anything for tldraw. No source mentions app stores.
- The native flag is undocumented on tldraw.dev, and its behaviour (unanchored regex over the full URL, globs disabled) is internal code that may change.
