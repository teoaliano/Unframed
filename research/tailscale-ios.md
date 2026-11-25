# Reaching the Mac over Tailscale from a SwiftUI iOS app

Question: what does a SwiftUI app (iPhone native screens over HTTP and WebSocket, iPad WKWebView of the Mac's web app) need to reach the Unframed engine on a Mac over Tailscale, with no relay?

Researched 2026-11-25 against Tailscale docs, Tailscale and Go source, and Apple developer docs. Claims marked **(unverified)** come from reasoning or community reports and need a device test.

## Short answer

- With the Tailscale iOS app connected, any app on the phone reaches tailnet peers through the system VPN tunnel. No entitlement, SDK or Network Extension is needed in our app. URLSession and WKWebView reach the Mac by MagicDNS name or 100.x address like any other host.
- The cleanest setup is `tailscale serve --bg <port>` on the Mac. It gives `https://<mac>.<tailnet>.ts.net` with a publicly trusted Let's Encrypt certificate, which URLSession and WKWebView trust with no ATS exceptions, and it proxies WebSocket upgrades.
- When Tailscale is off, our app cannot control it and has no supported API to read its state. Detect it by probing the engine with a short timeout and classifying the error, then point the user at the Tailscale app.
- Embedding Tailscale (TailscaleKit from `libtailscale`) is possible without a VPN entitlement, but it makes our app its own tailnet node with its own login, and it does not help WKWebView. Not worth it for v1.
- The free Personal plan covers this, as long as use is non-commercial.

## 1. Reaching a peer while the Tailscale VPN is on

- Tailscale on iOS is a VPN app. While it is connected, the OS routes tailnet traffic (100.64.0.0/10 and MagicDNS) through its tunnel for every app, so our app needs nothing Tailscale-specific. **(Standard iOS VPN behaviour; not stated on one Tailscale page.)**
- MagicDNS gives each device a short name (`monitoring`) and a fully qualified name (`monitoring.yak-bebop.ts.net`). Tailscale adds search domains so the short name works "in most cases"; devices shared from another tailnet need the full name. MagicDNS is on by default for tailnets created on or after 2022-10-20. https://tailscale.com/kb/1081/magicdns
- Use the full `*.ts.net` name in the app. HTTPS only works with it: "Bare hostnames like `https://machine-name` won't work with HTTPS." https://tailscale.com/kb/1153/enabling-https
- The 100.x address also works, but over HTTPS it fails certificate name checks, and over plain HTTP it needs an ATS exception (section 3). Prefer the name.

## 2. When Tailscale is off or disconnected

What happens:

- No tunnel means no route to 100.x. A request to a 100.x address goes out the default route and usually times out (`URLError.timedOut`), or worse, reaches whatever sits at that address on a carrier CGNAT. **(unverified)**
- A `*.ts.net` machine name only resolves through MagicDNS, so with the tunnel down the lookup is expected to fail fast (`URLError.cannotFindHost` / `dnsLookupFailed`). **(unverified: confirm on device whether public DNS answers NXDOMAIN for machine names.)**
- iOS allows one active VPN at a time: "iOS and Android enforce a limit of running only one VPN at a time... it is not possible to have more than one active VPN on these platforms." Turning on a work or privacy VPN drops Tailscale. https://tailscale.com/kb/1105/other-vpns
- Forum reports describe Tailscale showing "connected" while 100.x peers are unreachable after network changes or VPN switches, fixed by relaunching the Tailscale app. So "VPN up" does not guarantee "Mac reachable". https://forum.tailscale.com/t/ts-connection-while-concurrently-using-3rd-party-vpn-on-ios/813, https://forum.tailscale.com/t/ios-connection-does-not-restart/195

How the app can tell:

- `NEVPNManager` manages only the app's own Personal VPN configuration ("An object to create and manage a Personal VPN configuration"), so it cannot read Tailscale's status. https://developer.apple.com/documentation/networkextension/nevpnmanager
- There is no public API for another app's VPN state. Apple forum threads on detection end in heuristics (checking `utun` interfaces), which other system features also use, so they are unreliable. https://developer.apple.com/forums/thread/684007, https://developer.apple.com/forums/thread/650650
- `NWPathMonitor` reports path changes ("monitor and react to network changes", https://developer.apple.com/documentation/network/nwpathmonitor). Use it as a trigger to re-probe, not as the answer: it says whether the phone has a network, not whether the Mac is reachable.
- Recommended: a health endpoint on the engine, probed with a short timeout (2 to 5 s) on launch, on foreground, on `NWPathMonitor` updates and after a WebSocket drop. Map errors to states: DNS failure ("Tailscale looks off"), timeout ("Mac asleep, offline or Tailscale off"), TLS or HTTP error ("engine problem"). Show a button that opens the Tailscale app.
- Tailscale on iOS ships Shortcuts actions (Connect, Disconnect, Get Status, Toggle), which a user can automate. Our app cannot call them directly. https://tailscale.com/kb/1233/mac-ios-shortcuts
- VPN On Demand (Tailscale 1.48+ on iOS) can bring the tunnel up automatically "when iOS or macOS detect a connection to a hostname that ends in `*.ts.net`", but only when the interface rule is "Do Nothing", and only one VPN app may have On Demand enabled at a time. If another VPN connects, iOS disables On Demand for Tailscale until a manual reconnect. Worth recommending in onboarding, since it makes our `*.ts.net` requests wake the tunnel. https://tailscale.com/kb/1291/ios-vpn-on-demand

## 3. HTTPS on the tailnet and iOS trust (ATS)

Certificates:

- Tailscale gets device certificates from Let's Encrypt, a public CA, for `<machine>.<tailnet>.ts.net`, using a DNS-01 challenge. The private key stays on the machine. Requires MagicDNS plus "HTTPS Certificates" enabled on the admin console's DNS page. https://tailscale.com/kb/1153/enabling-https
- Privacy cost: every issued certificate goes into the public Certificate Transparency log with the machine's full name. "Do not enable the HTTPS feature if any of your machine names contain sensitive information." Only machines that request a certificate appear. https://tailscale.com/kb/1153/enabling-https
- `tailscale cert` writes files that expire after 90 days, and `tailscaled` does not renew them. `tailscale serve` provisions and terminates TLS itself, so it avoids the renewal chore. https://tailscale.com/kb/1153/enabling-https, https://tailscale.com/kb/1242/tailscale-serve

`tailscale serve`:

- `tailscale serve --bg 3000` proxies `http://127.0.0.1:3000` at `https://<device>.<tailnet>.ts.net`. HTTPS is the default (`--https=<port>`), `--http=<port>` serves plain HTTP. With `--bg` it "runs persistently in the background" and resumes after reboot or `tailscale down`/`up`. Only `http://127.0.0.1` is supported as a proxy target, which fits an engine bound to localhost. https://tailscale.com/kb/1242/tailscale-serve
- Serve is tailnet-only. Funnel is the public version, and a port is one or the other. https://tailscale.com/kb/1312/serve
- Mac App Store and Standalone builds of Tailscale "can use Serve to share ports but not files or directories", so port proxying works with any Mac install. https://tailscale.com/kb/1242/tailscale-serve
- Serve adds identity headers such as `Tailscale-User-Login` to proxied requests, which the engine could use for authorization. https://tailscale.com/kb/1312/serve

ATS:

- ATS requires HTTPS for the URL loading system, a certificate chaining to an anchor in the OS trust store, RSA 2048+ or ECC 256+ keys, SHA-256+, TLS 1.2+, AES ciphers and ECDHE forward secrecy. https://developer.apple.com/documentation/security/preventing-insecure-network-connections
- Let's Encrypt chains to ISRG Root X1, which is in Apple's trust store, and Go's TLS server (used by `tailscaled`) meets the cipher rules. So `https://<mac>.<tailnet>.ts.net` passes ATS with no Info.plist exceptions, in both URLSession and WKWebView. **(Inference from the requirements; confirm on device.)**
- Plain HTTP fallback: since iOS 17, "ATS no longer allows connections to IP addresses by default", so `http://100.x.y.z` needs that IP or a CIDR in `NSExceptionDomains`. `NSAllowsLocalNetworking` covers unqualified domains, `.local` and IP addresses. A `http://<mac>.<tailnet>.ts.net` URL would need a per-domain `NSExceptionAllowsInsecureHTTPLoads`. https://developer.apple.com/documentation/bundleresources/information-property-list/nsapptransportsecurity/nsallowslocalnetworking
- `NSAllowsArbitraryLoadsInWebContent` lifts ATS for WKWebView only. Not needed if the iPad loads the HTTPS serve URL. https://developer.apple.com/documentation/bundleresources/information-property-list/nsapptransportsecurity
- ATS does not apply to the Network framework or CFNetwork, so a raw `NWConnection` WebSocket to 100.x would not be blocked by ATS. https://developer.apple.com/documentation/security/preventing-insecure-network-connections

## 4. WebSockets through `tailscale serve`

- Tailscale's Serve docs do not mention WebSockets.
- Serve's HTTP proxy is Go's `httputil.ReverseProxy` (`ipn/ipnlocal/serve.go`, `reverseProxy.ServeHTTP`). https://github.com/tailscale/tailscale/blob/main/ipn/ipnlocal/serve.go
- `ReverseProxy` has proxied WebSocket requests automatically since Go 1.12 ("now automatically proxies WebSocket requests", https://go.dev/doc/go1.12). The source says "Upgrade requests (RFC 9110, section 7.8) are forwarded", but rejects an Upgrade on a non-HTTP/1 connection ("client tried to use Upgrade header on non-HTTP/1 connection"). https://github.com/golang/go/blob/master/src/net/http/httputil/reverseproxy.go
- So `wss://<mac>.<tailnet>.ts.net/...` works for HTTP/1.1 upgrades, which is what `URLSessionWebSocketTask` and browsers normally use. WebSocket over HTTP/2 (RFC 8441 extended CONNECT) would be refused. **(Test WKWebView on iPad specifically.)** Third-party projects document `wss://` through Serve in practice. https://docs.openclaw.ai/gateway/tailscale.md

## 5. Two VPNs and Network Extensions

- One active VPN at a time on iOS (section 2). Our app must not ship its own Packet Tunnel or Personal VPN, or it would fight Tailscale for the slot. https://tailscale.com/kb/1105/other-vpns
- Only one VPN app can have On Demand enabled at a time. https://tailscale.com/kb/1291/ios-vpn-on-demand

## 6. Embedding Tailscale in the app

- `tsnet` "embeds a Tailscale node directly into a Go program" on a userspace gVisor TCP/IP stack, with no root and no system daemon. It offers `Server.Dial`, `Server.HTTPClient`, `AuthKey`, `Ephemeral` and a state `Dir`. https://pkg.go.dev/tailscale.com/tsnet
- `libtailscale` (BSD-3-Clause) wraps tsnet as a C library (`libtailscale.a`, `tailscale.h`). Its `swift/` directory is TailscaleKit, "an embedded network interface" for reaching tailnet nodes, with frameworks for macOS, iOS ("suitable for app-store submissions") and the simulator (Xcode 16.1+, `make ios`, `make ios-fat`). It extends URLSession through a loopback proxy: `URLSessionConfiguration.tailscaleSession(...)`. The LocalAPI is "functional (though somewhat incomplete)". The repo has no releases. https://github.com/tailscale/libtailscale, https://github.com/tailscale/libtailscale/tree/main/swift
- Community packages built the same way (tsnet_flutter, tailscale.dart) state iOS support with no VPN entitlement. https://pub.dev/documentation/tsnet_flutter/0.3.0

Trade-offs:

- For: works with the Tailscale app off or absent, coexists with another VPN, and the app knows its own connection state.
- Against:
  - The app becomes a separate tailnet node and needs its own login (interactive URL or auth key) and Keychain state.
  - It adds a Go runtime and binary size, plus build work for an xcframework with no releases.
  - It reaches the tailnet only from inside our process while foregrounded **(iOS background limits; unverified)**.
  - WKWebView cannot use a custom URLSession, so the iPad web view would need a local proxy or a custom scheme handler.
  - It needs re-testing whenever Tailscale changes.
- Verdict: rely on the Tailscale app for v1. Revisit embedding only if "Tailscale off" support tickets dominate.

## 7. Terms and pricing

- The Personal plan is $0, "free forever": up to 6 users, unlimited user devices, "nearly all of Tailscale's offerings", MagicDNS included. It is "only suitable for non-commercial use". Tailnets on public email domains (Gmail, Apple, GitHub) land on Personal automatically. A custom-domain tailnet is treated as business use but can choose the free plan for personal use. https://tailscale.com/pricing
- MagicDNS is on all plans. https://tailscale.com/kb/1081/magicdns
- Each Unframed user brings their own tailnet, and Unframed does not run one. An Unframed user who uses it for paid work is on their own question of Tailscale plan; the free plan's wording is "non-commercial". **(Read the Terms of Service before stating this to users.)**

## Open questions to test on a device

1. Error codes when Tailscale is off: `*.ts.net` (NXDOMAIN, fast?) against 100.x (timeout?).
2. Does WKWebView on iPadOS open WebSockets to the Serve URL over HTTP/1.1, or try HTTP/2 extended CONNECT?
3. Does a 100.x connection trigger the iOS Local Network permission prompt? (Not checked.)
4. Does VPN On Demand with a `*.ts.net` trigger reliably wake Tailscale when our app makes a request?
5. Does the engine's port suit `tailscale serve --bg` with the Mac App Store build of Tailscale (CLI access)?
