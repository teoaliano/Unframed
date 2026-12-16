import { describe, expect, it } from "vitest";
import {
  BRIDGE_PATH,
  bridgeTag,
  crossSiteCookieNames,
  nextCrossSite,
  htmlInjector,
  loopbackGuard,
  ORIGIN_KEYED,
  proxiedResponseHeaders,
  rewriteLocation,
  screenBridgeSource,
  seededCookieHeader,
  seededSetCookies,
  stateBlock,
  stateReaderSource,
  upstreamRequestHeaders,
} from "../src/index.ts";

const proxyOrigin = "http://127.0.0.1:4101";

describe("Location rewriting", () => {
  it.each([
    ["http://localhost:3000/", "http://127.0.0.1:4101/"],
    ["http://127.0.0.1:3000/dashboard?tab=1", "http://127.0.0.1:4101/dashboard?tab=1"],
    ["http://[::1]:3000#top", "http://127.0.0.1:4101#top"],
    ["http://LOCALHOST:3000", "http://127.0.0.1:4101"],
  ])("points %j at the proxy", (location, rewritten) => {
    expect(rewriteLocation(location, 3000, proxyOrigin)).toBe(rewritten);
  });

  it.each([["/relative"], ["http://localhost:30001/"], ["http://localhost:4000/"], ["https://accounts.example.com/login?next=http://localhost:3000/"], ["http://evil.localhost:3000/"]])(
    "keeps %j",
    (location) => {
      expect(rewriteLocation(location, 3000, proxyOrigin)).toBe(location);
    },
  );
});

describe("upstream request headers", () => {
  const base = { host: "127.0.0.1:4101", origin: "http://127.0.0.1:4101", accept: "*/*", cookie: "session=1" };

  it("keeps the browser's Host and Origin on ordinary requests", () => {
    expect(upstreamRequestHeaders(base, { path: "/dashboard", upgrade: false })).toEqual(base);
  });

  it.each([["/_next/static/chunk.js"], ["/__nextjs_original-stack-frames"]])("rewrites Origin to the proxy on localhost on %j and keeps Host", (path) => {
    expect(upstreamRequestHeaders(base, { path, upgrade: false })).toEqual({ ...base, origin: "http://localhost:4101" });
  });

  it.each([["/_next/webpack-hmr?page=/"], ["/?token=abc"], ["/ws"]])("gives an upgrade on %j an Origin and a Host that agree, both the proxy on localhost", (path) => {
    expect(upstreamRequestHeaders(base, { path, upgrade: true })).toEqual({ ...base, host: "localhost:4101", origin: "http://localhost:4101" });
    expect(upstreamRequestHeaders({ ...base, host: "localhost:4101", origin: "http://localhost:4101" }, { path, upgrade: true })).toEqual({ ...base, host: "localhost:4101", origin: "http://localhost:4101" });
  });

  it.each([
    ["http://localhost:4101", "localhost:4101", 4101],
    ["https://localhost:4101", "localhost:4101", 4101],
    ["http://127.0.0.1:4101", "localhost:4101", 4101],
    ["http://[::1]:4101", "[::1]:4101", 4101],
    ["HTTP://LocalHost:4101", "LOCALHOST:4101", 4101],
    ["http://localhost", "localhost", 80],
    ["https://localhost", "localhost:443", 443],
    ["http://localhost:80", "127.0.0.1", 80],
    ["http://localhost:4000", "localhost:4101", undefined],
    ["https://localhost:4101", "localhost:443", undefined],
    ["https://evil.example", "localhost:4101", undefined],
    ["http://localhost:4101", "evil.example:4101", undefined],
    ["null", "localhost:4101", undefined],
  ])("readdresses Origin %s with Host %s to the proxy on localhost exactly when the loopback guard takes them for one page's", (origin, host, port) => {
    const readdressed = port === undefined ? { origin, host } : { origin: `http://localhost:${port}`, host: `localhost:${port}` };
    expect(upstreamRequestHeaders({ origin, host }, { path: "/_next/x", upgrade: true })).toEqual(readdressed);
    expect(loopbackGuard({ origin, host }).allowed).toBe(port !== undefined);
  });

  it("adds no Origin where the browser sent none, and leaves Host alone then", () => {
    const { origin: _origin, ...noOrigin } = base;
    expect(upstreamRequestHeaders(noOrigin, { path: "/_next/x", upgrade: true })).toEqual(noOrigin);
  });

  it.each([["null"], ["https://evil.example"], ["http://127.0.0.1:3000"], ["http://localhost"]])("rewrites neither Origin %j nor Host when the Origin does not name the proxy", (origin) => {
    expect(upstreamRequestHeaders({ ...base, origin }, { path: "/ws", upgrade: true })).toEqual({ ...base, origin });
  });

  it("drops the cookies of an unsafe request another site started, the way SameSite=Lax would have", () => {
    const posted = { ...base, cookie: "s=1", "sec-fetch-site": "cross-site" };
    expect(upstreamRequestHeaders({ ...posted, origin: "https://evil.example" }, { path: "/api", upgrade: false, method: "POST" }).cookie).toBeUndefined();
    expect(upstreamRequestHeaders({ ...posted, origin: undefined }, { path: "/api", upgrade: false, method: "POST" }).cookie).toBeUndefined();
    expect(upstreamRequestHeaders({ ...posted, origin: "http://127.0.0.1:4000" }, { path: "/api", upgrade: false, method: "POST" }).cookie).toBe("s=1");
    expect(upstreamRequestHeaders({ ...posted, origin: "https://evil.example", "sec-fetch-mode": "navigate" }, { path: "/api", upgrade: false, method: "GET" }).cookie).toBe("s=1");
    expect(upstreamRequestHeaders({ ...posted, "sec-fetch-site": "same-origin" }, { path: "/api", upgrade: false, method: "POST" }).cookie).toBe("s=1");
  });

  it.each([
    ["an image", { "sec-fetch-mode": "no-cors", "sec-fetch-dest": "image" }],
    ["a script", { "sec-fetch-mode": "no-cors", "sec-fetch-dest": "script" }],
    ["a fetch", { "sec-fetch-mode": "cors", "sec-fetch-dest": "empty", origin: "https://evil.example" }],
  ])("drops, on %s another site loads, the cookies the app did not set SameSite=None, the way SameSite=Lax would have", (_kind, fetched) => {
    const { origin: _origin, ...noOrigin } = base;
    const loaded = { ...noOrigin, cookie: "s=1; state=abc", "sec-fetch-site": "cross-site", ...fetched };
    expect(upstreamRequestHeaders(loaded, { path: "/api/me", upgrade: false, method: "GET", crossSite: new Set(["state"]) }).cookie).toBe("state=abc");
    expect(upstreamRequestHeaders(loaded, { path: "/api/me", upgrade: false, method: "GET" }).cookie).toBeUndefined();
  });

  it("keeps the cookies on a page another site opens, on the Screen's own loads, and on requests a browser did not label", () => {
    const { origin: _origin, ...noOrigin } = base;
    const crossSite = new Set<string>();
    const opened = { ...noOrigin, cookie: "s=1", "sec-fetch-site": "cross-site", "sec-fetch-mode": "navigate", "sec-fetch-dest": "iframe" };
    expect(upstreamRequestHeaders(opened, { path: "/", upgrade: false, method: "GET", crossSite }).cookie).toBe("s=1");
    expect(upstreamRequestHeaders({ ...opened, "sec-fetch-dest": "document" }, { path: "/callback", upgrade: false, method: "GET", crossSite }).cookie).toBe("s=1");
    expect(upstreamRequestHeaders({ ...noOrigin, cookie: "s=1", "sec-fetch-site": "same-origin", "sec-fetch-mode": "no-cors" }, { path: "/a.png", upgrade: false, method: "GET", crossSite }).cookie).toBe("s=1");
    expect(upstreamRequestHeaders({ ...base, cookie: "s=1", "sec-fetch-site": "cross-site", "sec-fetch-mode": "cors" }, { path: "/api", upgrade: false, method: "GET", crossSite }).cookie).toBe("s=1");
    expect(upstreamRequestHeaders({ ...noOrigin, cookie: "s=1" }, { path: "/api", upgrade: false, method: "GET", crossSite }).cookie).toBe("s=1");
  });

  it("keeps, on an unsafe request from another site, the cookies the app itself set SameSite=None", () => {
    const answered = proxiedResponseHeaders({ "set-cookie": ["state=abc; Path=/; SameSite=None; Secure", "s=1; SameSite=Lax"] }, { upstreamPort: 3000, proxyOrigin });
    expect(answered.crossSite).toEqual(new Map([["state", true], ["s", false]]));
    const posted = { ...base, cookie: "s=1; state=abc", "sec-fetch-site": "cross-site", origin: "null" };
    expect(upstreamRequestHeaders(posted, { path: "/callback", upgrade: false, method: "POST", crossSite: new Set(["state"]) }).cookie).toBe("state=abc");
  });

  it("records which cookies the app set SameSite=None as a change only when the set changes, and reads a saved set back", () => {
    const held = new Set(["state"]);
    expect(nextCrossSite(held, new Map([["state", true]]))).toBeUndefined();
    expect(nextCrossSite(held, new Map([["s", false]]))).toBeUndefined();
    expect(nextCrossSite(held, new Map([["nonce", true]]))).toEqual(new Set(["state", "nonce"]));
    expect(nextCrossSite(held, new Map([["state", false]]))).toEqual(new Set());
    expect(crossSiteCookieNames(["state", "nonce", "state", 3, ""])).toEqual(["nonce", "state"]);
    expect(crossSiteCookieNames({ state: true })).toEqual([]);
  });

  it("asks for an unencoded body when the request accepts HTML", () => {
    const headers = { ...base, accept: "text/html,application/xhtml+xml", "accept-encoding": "gzip, br" };
    expect(upstreamRequestHeaders(headers, { path: "/", upgrade: false })["accept-encoding"]).toBe("identity");
    expect(upstreamRequestHeaders({ ...base, "accept-encoding": "gzip" }, { path: "/app.js", upgrade: false })["accept-encoding"]).toBe("gzip");
  });
});

describe("proxied response headers", () => {
  it("swaps X-Frame-Options and the app's frame-ancestors for loopback-only frame-ancestors, keeps the rest of the CSP, and rewrites Location", () => {
    const answered = proxiedResponseHeaders(
      {
        "x-frame-options": "DENY",
        "content-security-policy": "frame-ancestors 'none'; script-src 'self'; img-src *",
        location: "http://localhost:3000/",
        "set-cookie": ["a=1; SameSite=Lax"],
      },
      { upstreamPort: 3000, proxyOrigin },
    );
    expect(answered.headers).toEqual({
      "content-security-policy": "script-src 'self'; img-src *; frame-ancestors http://localhost:* http://127.0.0.1:*",
      location: "http://127.0.0.1:4101/",
      "set-cookie": ["a=1; SameSite=None; Secure"],
      "origin-agent-cluster": "?1",
    });
    expect(answered.nonce).toBeUndefined();
  });

  it("marks every cookie SameSite=None and Secure, so it holds in a frame on another site", () => {
    expect(proxiedResponseHeaders({ "set-cookie": "s=1; Path=/; samesite=strict; HttpOnly" }, { upstreamPort: 3000, proxyOrigin }).headers["set-cookie"]).toEqual(["s=1; Path=/; HttpOnly; SameSite=None; Secure"]);
    expect(proxiedResponseHeaders({ "set-cookie": ["a=1; Secure; SameSite=Lax", "b=2"] }, { upstreamPort: 3000, proxyOrigin }).headers["set-cookie"]).toEqual(["a=1; SameSite=None; Secure", "b=2; SameSite=None; Secure"]);
  });

  it("lets only a page on this machine frame the app, whether or not the app sent a CSP", () => {
    const LOOPBACK_ONLY = "frame-ancestors http://localhost:* http://127.0.0.1:*";
    expect(proxiedResponseHeaders({ "content-security-policy": "frame-ancestors 'self'" }, { upstreamPort: 3000, proxyOrigin }).headers).toEqual({ "content-security-policy": LOOPBACK_ONLY, "origin-agent-cluster": "?1" });
    expect(proxiedResponseHeaders({ "content-type": "text/html" }, { upstreamPort: 3000, proxyOrigin }).headers).toEqual({ "content-type": "text/html", "content-security-policy": LOOPBACK_ONLY, "origin-agent-cluster": "?1" });
  });

  it("keys every page to its own origin, even one whose app asked to share its site's agent cluster, so each Screen's port can run in a process of its own", () => {
    expect(proxiedResponseHeaders({ "content-type": "text/html" }, { upstreamPort: 3000, proxyOrigin }).headers["origin-agent-cluster"]).toBe(ORIGIN_KEYED);
    expect(proxiedResponseHeaders({ "origin-agent-cluster": "?0" }, { upstreamPort: 3000, proxyOrigin }).headers["origin-agent-cluster"]).toBe("?1");
  });

  it("finds the script nonce so the injected tag can carry it", () => {
    const answered = proxiedResponseHeaders({ "content-security-policy": "default-src 'self'; script-src 'nonce-r4nd0m+/=' 'strict-dynamic'" }, { upstreamPort: 3000, proxyOrigin });
    expect(answered.nonce).toBe("r4nd0m+/=");
    expect(bridgeTag(answered.nonce)).toBe(`<script src="${BRIDGE_PATH}" nonce="r4nd0m+/="></script>`);
    expect(bridgeTag(undefined)).toBe('<script src="/__unframed/bridge.js"></script>');
    expect(proxiedResponseHeaders({ "content-security-policy": "default-src 'nonce-abc'" }, { upstreamPort: 3000, proxyOrigin }).nonce).toBe("abc");
  });
});

describe("a Screen's state in the page", () => {
  it("travels as a JSON data block no mock body can close, read and removed by the bridge right after it", () => {
    const state = { steps: [], mocks: [{ url: "/api/x", body: "</script><script>alert(1)</script><!-- \u2028" }] };
    const block = stateBlock(state);
    expect(block.startsWith('<script type="application/json" id="__unframed_state">')).toBe(true);
    const inner = block.slice(block.indexOf(">") + 1, block.lastIndexOf("</script>"));
    expect(inner).not.toContain("<");
    expect(JSON.parse(inner)).toEqual(state);

    const read = (block: unknown) => {
      const win: { document: unknown; __unframedScreenState?: unknown } = { document: { currentScript: { previousElementSibling: block } } };
      new Function("window", stateReaderSource())(win);
      return win.__unframedScreenState;
    };
    let removed = 0;
    const element = (id: string, type: string, textContent: string) => ({ id, type, textContent, remove: () => void (removed += 1) });
    expect(read(element("__unframed_state", "application/json", inner))).toEqual(state);
    expect(removed).toBe(1);
    expect(read(element("__unframed_state", "text/javascript", inner))).toBeUndefined();
    expect(read(element("page-data", "application/json", inner))).toBeUndefined();
    expect(read(element("__unframed_state", "application/json", "{not json"))).toBeUndefined();
    expect(read(null)).toBeUndefined();
    expect(bridgeTag(undefined, "frozen-1")).toBe(`<script src="${BRIDGE_PATH}?restore=frozen-1"></script>`);
  });

  it("writes the state's seeded localStorage keys before the app's own scripts run, and survives storage the page may not use", () => {
    const seeded = (state: unknown, storage: unknown) => {
      const block = stateBlock(state);
      const inner = block.slice(block.indexOf(">") + 1, block.lastIndexOf("</script>"));
      const win = { localStorage: storage, document: { currentScript: { previousElementSibling: { id: "__unframed_state", type: "application/json", textContent: inner, remove: () => undefined } } } };
      new Function("window", stateReaderSource())(win);
    };
    const kept = new Map<string, string>([["theme", "light"], ["other", "kept"]]);
    seeded({ steps: [], mocks: [], seed: { local: { theme: "dark", "user:1": '{"name":"Ada"}' }, cookies: { session: "x" } } }, { setItem: (key: string, value: string) => void kept.set(key, value) });
    expect(Object.fromEntries(kept)).toEqual({ theme: "dark", other: "kept", "user:1": '{"name":"Ada"}' });
    expect(() =>
      seeded({ steps: [], mocks: [], seed: { local: { theme: "dark" } } }, {
        setItem: () => {
          throw new Error("QuotaExceededError");
        },
      }),
    ).not.toThrow();
  });
});

describe("HTML injection over a stream", () => {
  const TAG = bridgeTag(undefined);
  const run = (chunks: ReadonlyArray<string>) => {
    const injector = htmlInjector(TAG);
    const out = chunks.map((chunk) => injector.push(chunk)).join("") + injector.end();
    return { out, injected: injector.injected() };
  };

  it("puts the tag right after <head>", () => {
    expect(run(["<!doctype html><html><head><title>x</title></head><body></body></html>"])).toEqual({
      out: `<!doctype html><html><head>${TAG}<title>x</title></head><body></body></html>`,
      injected: true,
    });
  });

  it("finds a <head> with attributes, in any case", () => {
    expect(run(['<html><HEAD lang="en">', "<title>x</title>"]).out).toBe(`<html><HEAD lang="en">${TAG}<title>x</title>`);
  });

  it.each([
    [["<html><he", "ad><title>x</title>"]],
    [["<html><", "head", "><title>x</title>"]],
    [["<html><head data-x=\"1", "\"><title>x</title>"]],
    [[..."<html><head><title>x</title>"]],
  ])("finds a <head> split across chunks %j", (chunks) => {
    const head = chunks.join("").slice(0, chunks.join("").indexOf("<title>"));
    expect(run(chunks)).toEqual({ out: `${head}${TAG}<title>x</title>`, injected: true });
  });

  it("streams what comes before <head> without holding it back", () => {
    const injector = htmlInjector(TAG);
    expect(injector.push("<!doctype html><html lang=\"en\">")).toBe("<!doctype html><html lang=\"en\">");
    expect(injector.push("<he")).toBe("");
    expect(injector.push("ad>")).toBe(`<head>${TAG}`);
    expect(injector.push("<title>")).toBe("<title>");
  });

  it("does not take <header> for <head>", () => {
    expect(run(["<html><body><header>x</header></body></html>"])).toEqual({ out: "<html><body><header>x</header></body></html>", injected: false });
  });

  it("passes through untouched when <body> comes first or the stream ends", () => {
    expect(run(["<html><bo", "dy><head></head></body>"])).toEqual({ out: "<html><body><head></head></body>", injected: false });
    expect(run(["just text <", "b"])).toEqual({ out: "just text <b", injected: false });
    expect(run([""])).toEqual({ out: "", injected: false });
  });

  it("passes everything after the injection through unchanged", () => {
    expect(run(["<head>", "<head>", "</head>"]).out).toBe(`<head>${TAG}<head></head>`);
  });
});

describe("the Screen bridge", () => {
  const load = (ancestor: string | undefined, extra: Record<string, unknown> = {}) => {
    const posted: Array<{ message: any; to: string }> = [];
    const listeners: Record<string, Array<(event: any) => void>> = {};
    const frames: Array<() => void> = [];
    const parent = { postMessage: (message: unknown, to: string) => posted.push({ message, to }) };
    const win: any = {
      parent,
      top: parent,
      frames: [],
      location: { origin: "http://127.0.0.1:4101", href: "http://127.0.0.1:4101/dashboard", pathname: "/dashboard", search: "", hash: "", ancestorOrigins: ancestor === undefined ? [] : [ancestor] },
      document: { readyState: "loading", referrer: "", head: { appendChild: () => undefined }, createElement: () => ({ src: "" }), addEventListener: () => undefined, querySelector: () => null },
      console: { error: () => undefined },
      addEventListener: (type: string, listener: (event: any) => void) => (listeners[type] ??= []).push(listener),
      requestAnimationFrame: (callback: () => void) => frames.push(callback),
      ...extra,
    };
    new Function("window", screenBridgeSource())(win);
    return { win, posted, listeners, frames };
  };

  it("passes the dialog gate down to the page's own frames, and a frame nested in the page asks its parent for it", () => {
    const told: unknown[] = [];
    const child = { postMessage: (message: unknown) => told.push(message) };
    const stranger = { postMessage: (message: unknown) => told.push({ stranger: message }) };
    const { win, listeners } = load("http://127.0.0.1:8787", { frames: [child] });
    const hear = (event: any) => {
      for (const listener of listeners.message ?? []) listener(event);
    };
    hear({ source: win.parent, origin: "http://127.0.0.1:8787", data: { type: "unframed:screen:modals", allowed: true } });
    hear({ source: child, origin: "http://127.0.0.1:4101", data: { type: "unframed:screen:modals:ask" } });
    hear({ source: stranger, origin: "http://127.0.0.1:4101", data: { type: "unframed:screen:modals:ask" } });
    hear({ source: child, origin: "http://127.0.0.1:4101", data: { type: "unframed:screen:modals", allowed: false } });
    expect(told).toEqual([
      { type: "unframed:screen:modals", allowed: true },
      { type: "unframed:screen:modals", allowed: true },
    ]);

    const nested = load("http://127.0.0.1:4101", { top: {} });
    expect(nested.posted.filter((each) => each.message.type === "unframed:screen:modals:ask")).toEqual([{ message: { type: "unframed:screen:modals:ask" }, to: "*" }]);
  });

  it("offers window.unframed.dials and reports readiness and first paint to a loopback parent", () => {
    const { win, posted, listeners, frames } = load("http://127.0.0.1:8787");
    expect(typeof win.unframed.dials).toBe("function");
    expect(posted.filter((entry) => entry.message.type.startsWith("unframed:screen:"))).toEqual([{ message: { type: "unframed:screen:ready", href: "http://127.0.0.1:4101/dashboard", route: "/dashboard", state: false }, to: "http://127.0.0.1:8787" }]);
    for (const listener of listeners.DOMContentLoaded ?? []) listener({});
    while (frames.length > 0) frames.shift()!();
    expect(posted.at(-1)).toEqual({ message: { type: "unframed:screen:paint", href: "http://127.0.0.1:4101/dashboard" }, to: "http://127.0.0.1:8787" });
  });

  it("tells the parent once when the person first uses the page, and not for events a script dispatched", () => {
    const { posted, listeners } = load("http://127.0.0.1:8787");
    const used = () => posted.filter((entry) => entry.message.type === "unframed:screen:input");
    for (const type of ["pointerdown", "keydown", "wheel", "input"]) for (const listener of listeners[type] ?? []) listener({ type, isTrusted: false });
    expect(used()).toEqual([]);
    for (const type of ["keydown", "pointerdown"]) for (const listener of listeners[type] ?? []) listener({ type, isTrusted: true });
    expect(used()).toEqual([{ message: { type: "unframed:screen:input", href: "http://127.0.0.1:4101/dashboard" }, to: "http://127.0.0.1:8787" }]);
  });

  it("carries the edit bridge, which says ready to the loopback parent and answers its hello", () => {
    const { posted, listeners, win } = load("http://127.0.0.1:8787");
    expect(posted.filter((entry) => entry.message.type === "unframed:edit:ready")).toEqual([{ message: { type: "unframed:edit:ready" }, to: "http://127.0.0.1:8787" }]);
    for (const listener of listeners.message ?? []) listener({ source: win.parent, origin: "http://127.0.0.1:8787", data: { type: "unframed:edit:hello" } });
    expect(posted.filter((entry) => entry.message.type === "unframed:edit:ready")).toHaveLength(2);
  });

  it("marks a cookie the page's script writes SameSite=None and Secure, so it holds in a frame on another site", () => {
    const written: string[] = [];
    class FakeDocument {}
    Object.defineProperty(FakeDocument.prototype, "cookie", { configurable: true, get: () => written.join("; "), set: (value: string) => void written.push(value) });
    const { win } = load("http://127.0.0.1:8787", { Document: FakeDocument });
    const doc = new win.Document();
    doc.cookie = "theme=dark; Path=/; SameSite=Lax";
    expect(written).toEqual(["theme=dark; Path=/; SameSite=None; Secure"]);
    expect(doc.cookie).toBe("theme=dark; Path=/; SameSite=None; Secure");
  });

  it("marks a cookie the page's script sets through the Cookie Store API SameSite=None, whatever it asked for", async () => {
    const set: unknown[] = [];
    class FakeCookieStore {
      async set(...args: unknown[]) {
        set.push(args);
      }
    }
    const { win } = load("http://127.0.0.1:8787", { CookieStore: FakeCookieStore });
    const store = new win.CookieStore();
    await store.set("theme", "dark");
    await store.set({ name: "sid", value: "1", path: "/", sameSite: "lax", expires: 1 });
    expect(set).toEqual([[{ name: "theme", value: "dark", sameSite: "none" }], [{ name: "sid", value: "1", path: "/", sameSite: "none", expires: 1 }]]);
  });

  it("tells nothing to a parent that is not on this machine", () => {
    const { posted, listeners, frames } = load("https://evil.example");
    for (const listener of listeners.DOMContentLoaded ?? []) listener({});
    while (frames.length > 0) frames.shift()!();
    expect(posted).toEqual([]);
  });
});

describe("cookies a Screen state seeds", () => {
  it("join the cookies the browser sent, replacing one of the same name", () => {
    expect(seededCookieHeader(undefined, [{ name: "session", value: "seeded" }])).toBe("session=seeded");
    expect(seededCookieHeader("theme=dark; session=old", [{ name: "session", value: "seeded" }, { name: "consent", value: "yes" }])).toBe("theme=dark; session=seeded; consent=yes");
    expect(seededCookieHeader("theme=dark", [])).toBe("theme=dark");
  });

  it("are set on the page's answer for the whole app, as cookies a framed Screen keeps, HttpOnly when the cookie they restore was", () => {
    expect(seededSetCookies([{ name: "session", value: "seeded" }])).toEqual(["session=seeded; Path=/; SameSite=None; Secure"]);
    expect(seededSetCookies([{ name: "session", value: "kept", httpOnly: true }])).toEqual(["session=kept; Path=/; HttpOnly; SameSite=None; Secure"]);
    expect(seededSetCookies([])).toEqual([]);
  });
});
