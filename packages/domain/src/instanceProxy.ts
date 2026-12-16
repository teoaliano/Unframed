import { scriptJson } from "./scriptJson.ts";
import { LOOPBACK_FRAME_ANCESTORS, loopbackOriginPort, loopbackPagePort } from "./loopbackGuard.ts";

export const BRIDGE_PATH = "/__unframed/bridge.js";

export const ORIGIN_KEYED = "?1";

export type ProxyHeaderValue = string | ReadonlyArray<string> | undefined;
export type ProxyHeaders = { readonly [name: string]: ProxyHeaderValue };

const LOOPBACK_AUTHORITY = (port: number) => new RegExp(`^(https?:)?//(?:localhost|127\\.0\\.0\\.1|\\[::1\\]):${port}(?=[/?#]|$)`, "i");
const NEXT_DEV_PATH = /^\/(?:_next|__nextjs)/;
const NONCE = /'nonce-([A-Za-z0-9+/_=-]+)'/;

export const rewriteLocation = (location: string, upstreamPort: number, proxyOrigin: string): string =>
  location.replace(LOOPBACK_AUTHORITY(upstreamPort), proxyOrigin);

const first = (value: ProxyHeaderValue): string | undefined => (typeof value === "string" ? value : value?.[0]);

export const rewritesOrigin = (path: string, upgrade: boolean): boolean => upgrade || NEXT_DEV_PATH.test(path);

const SAFE_METHODS = new Set(["GET", "HEAD", "OPTIONS"]);

const laxWithholds = (headers: ProxyHeaders, method: string): boolean => {
  if (first(headers["sec-fetch-site"]) !== "cross-site" || loopbackOriginPort(first(headers.origin) ?? "") !== undefined) return false;
  const mode = first(headers["sec-fetch-mode"]);
  return !SAFE_METHODS.has(method.toUpperCase()) || (mode !== undefined && mode !== "navigate");
};

const cookieName = (pair: string): string => pair.slice(0, Math.max(pair.indexOf("="), 0)).trim();

const keptCookies = (header: string, crossSite: ReadonlySet<string>): string | undefined => {
  const kept = header
    .split(";")
    .map((pair) => pair.trim())
    .filter((pair) => pair !== "" && crossSite.has(cookieName(pair)));
  return kept.length === 0 ? undefined : kept.join("; ");
};

export const upstreamRequestHeaders = (
  headers: ProxyHeaders,
  input: { readonly path: string; readonly upgrade: boolean; readonly method?: string | undefined; readonly crossSite?: ReadonlySet<string> | undefined },
): Record<string, ProxyHeaderValue> => {
  const next: Record<string, ProxyHeaderValue> = { ...headers };
  const cookie = first(headers.cookie);
  if (cookie !== undefined && laxWithholds(headers, input.method ?? "GET")) {
    const kept = keptCookies(cookie, input.crossSite ?? new Set());
    if (kept === undefined) delete next.cookie;
    else next.cookie = kept;
  }
  const proxyPort = rewritesOrigin(input.path, input.upgrade) ? loopbackPagePort({ origin: first(headers.origin), host: first(headers.host) }) : undefined;
  if (proxyPort !== undefined) {
    next.origin = `http://localhost:${proxyPort}`;
    if (input.upgrade) next.host = `localhost:${proxyPort}`;
  }
  if (!input.upgrade && /text\/html/i.test(first(next.accept) ?? "")) next["accept-encoding"] = "identity";
  return next;
};

const directives = (policy: string): string[] =>
  policy
    .split(";")
    .map((directive) => directive.trim())
    .filter((directive) => directive !== "");

const nonceOf = (policy: string): string | undefined => {
  const named = new Map(directives(policy).map((directive) => [directive.split(/\s+/)[0]!.toLowerCase(), directive] as const));
  for (const name of ["script-src-elem", "script-src", "default-src"]) {
    const directive = named.get(name);
    if (directive !== undefined) return NONCE.exec(directive)?.[1];
  }
  return undefined;
};

const SAME_SITE_NONE = /;\s*samesite\s*=\s*none\s*(?=;|$)/i;

export const crossSiteCookieNames = (value: unknown): ReadonlyArray<string> =>
  Array.isArray(value) ? [...new Set(value.filter((name): name is string => typeof name === "string" && name !== ""))].sort() : [];

export const nextCrossSite = (current: ReadonlySet<string>, seen: ReadonlyMap<string, boolean>): ReadonlySet<string> | undefined => {
  const next = new Set(current);
  for (const [name, none] of seen) {
    if (none) next.add(name);
    else next.delete(name);
  }
  return next.size === current.size && [...next].every((name) => current.has(name)) ? undefined : next;
};

const COOKIE_NAME = /^[!#$%&'*+\-.^_`|~0-9A-Za-z]+$/;
const COOKIE_VALUE = /^[\x21\x23-\x2B\x2D-\x3A\x3C-\x5B\x5D-\x7E]*$/;

export const settableCookie = (name: string, value: unknown): value is string => COOKIE_NAME.test(name) && typeof value === "string" && COOKIE_VALUE.test(value);

export interface SeededCookie {
  readonly name: string;
  readonly value: string;
  readonly httpOnly?: boolean;
}

export const seededCookieHeader = (header: ProxyHeaderValue, cookies: ReadonlyArray<SeededCookie>): string => {
  const seeded = new Set(cookies.map((cookie) => cookie.name));
  const sent = (first(header) ?? "")
    .split(";")
    .map((pair) => pair.trim())
    .filter((pair) => pair !== "" && !seeded.has(cookieName(pair)));
  return [...sent, ...cookies.map((cookie) => `${cookie.name}=${cookie.value}`)].join("; ");
};

export const seededSetCookies = (cookies: ReadonlyArray<SeededCookie>): ReadonlyArray<string> => cookies.map((cookie) => crossSiteCookie(`${cookie.name}=${cookie.value}; Path=/${cookie.httpOnly === true ? "; HttpOnly" : ""}`));

export const crossSiteCookie = (cookie: string): string => `${cookie.replace(/;\s*(?:samesite(?:=[^;]*)?|secure)\s*(?=;|$)/gi, "")}; SameSite=None; Secure`;

export const proxiedResponseHeaders = (
  headers: ProxyHeaders,
  input: { readonly upstreamPort: number; readonly proxyOrigin: string },
): { readonly headers: Record<string, ProxyHeaderValue>; readonly nonce: string | undefined; readonly crossSite: ReadonlyMap<string, boolean> } => {
  const next: Record<string, ProxyHeaderValue> = { ...headers };
  delete next["x-frame-options"];
  const policy = first(next["content-security-policy"]) ?? "";
  next["content-security-policy"] = [...directives(policy).filter((directive) => !/^frame-ancestors(\s|$)/i.test(directive)), LOOPBACK_FRAME_ANCESTORS].join("; ");
  const location = first(next.location);
  if (location !== undefined) next.location = rewriteLocation(location, input.upstreamPort, input.proxyOrigin);
  const cookies = next["set-cookie"] === undefined ? [] : typeof next["set-cookie"] === "string" ? [next["set-cookie"]] : next["set-cookie"];
  if (cookies.length > 0) next["set-cookie"] = cookies.map(crossSiteCookie);
  const crossSite = new Map(cookies.map((cookie) => [cookieName(cookie.split(";")[0]!), SAME_SITE_NONE.test(cookie)] as const));
  next["origin-agent-cluster"] = ORIGIN_KEYED;
  return { headers: next, nonce: nonceOf(policy), crossSite };
};

const attribute = (value: string): string => value.replace(/&/g, "&amp;").replace(/"/g, "&quot;");

export const bridgeTag = (nonce: string | undefined, restore?: string): string => {
  const src = restore === undefined ? BRIDGE_PATH : `${BRIDGE_PATH}?restore=${encodeURIComponent(restore)}`;
  return nonce === undefined ? `<script src="${src}"></script>` : `<script src="${src}" nonce="${attribute(nonce)}"></script>`;
};

export const STATE_BLOCK_ID = "__unframed_state";

export const stateBlock = (state: unknown): string => `<script type="application/json" id="${STATE_BLOCK_ID}">${scriptJson(state)}</script>`;

function readStateBlock(win: any, id: string): void {
  const block = win.document.currentScript?.previousElementSibling;
  if (!block || block.id !== id || block.type !== "application/json") return;
  block.remove();
  try {
    win.__unframedScreenState = JSON.parse(block.textContent ?? "");
  } catch {
    return;
  }
  const local = win.__unframedScreenState?.seed?.local;
  if (local === null || typeof local !== "object") return;
  try {
    for (const key of Object.keys(local)) win.localStorage.setItem(key, String(local[key]));
  } catch {
    return;
  }
}

export const stateReaderSource = (): string => `(${readStateBlock.toString()})(window, ${JSON.stringify(STATE_BLOCK_ID)});\n`;

const HEAD_OPEN = /<head(?:\s[^>]*)?>/i;
const BODY_OPEN = /<body[\s>]/i;
const MAX_HELD_TAG = 4096;

export interface HtmlInjector {
  readonly push: (chunk: string) => string;
  readonly end: () => string;
  readonly injected: () => boolean;
}

export const htmlInjector = (tag: string): HtmlInjector => {
  let held = "";
  let done = false;
  let injected = false;
  const push = (chunk: string): string => {
    if (done) return chunk;
    const text = held + chunk;
    held = "";
    const head = HEAD_OPEN.exec(text);
    const body = BODY_OPEN.exec(text);
    if (head !== null && (body === null || head.index < body.index)) {
      done = true;
      injected = true;
      const at = head.index + head[0].length;
      return text.slice(0, at) + tag + text.slice(at);
    }
    if (body !== null) {
      done = true;
      return text;
    }
    const open = text.lastIndexOf("<");
    if (open === -1 || text.indexOf(">", open) !== -1 || text.length - open > MAX_HELD_TAG) return text;
    held = text.slice(open);
    return text.slice(0, open);
  };
  const end = (): string => {
    done = true;
    const rest = held;
    held = "";
    return rest;
  };
  return { push, end, injected: () => injected };
};
