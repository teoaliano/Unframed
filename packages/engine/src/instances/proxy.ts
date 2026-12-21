import { createHash } from "node:crypto";
import { readFile, rm, writeFile } from "node:fs/promises";
import http from "node:http";
import net from "node:net";
import { join } from "node:path";
import { StringDecoder } from "node:string_decoder";
import { pipeline, Transform, type Readable } from "node:stream";
import zlib from "node:zlib";
import {
  BRIDGE_PATH,
  carryUnframedParams,
  crossSiteCookieNames,
  bridgeTag,
  htmlInjector,
  loopbackGuard,
  mockLogEntries,
  MOCKS_EVENTS_PATH,
  ORIGIN_KEYED,
  MOCKS_LOG_BYTES,
  MOCKS_LOG_PATH,
  MOCKS_RECORD_BYTES,
  MOCKS_RECORD_PATH,
  MOCKS_SOURCE_PATH,
  nextCrossSite,
  proxiedResponseHeaders,
  recordedExchanges,
  REAL_MODULE_PARAM,
  restorePrefix,
  rewritesOrigin,
  seededCookieHeader,
  seededSetCookies,
  screenBridgeSource,
  sharesStorage,
  stateBlock,
  STORAGE_BODY_LIMIT,
  STORAGE_EVENTS_PATH,
  STORAGE_PATH,
  storageEventText,
  storageResetText,
  storageSeedSource,
  storageSyncSource,
  storageWriteOf,
  stateReaderSource,
  takeStateParam,
  takeUnframedParams,
  upstreamRequestHeaders,
  type FrozenState,
  type SeededCookie,
} from "@unframed/domain";
import { listenBothLoopbacks } from "../listen.ts";
import { worktreeGitDir } from "../repositories/git.ts";
import { listeningHost } from "./processes.ts";
import type { MockFiles } from "./mockFiles.ts";
import type { SharedStorage } from "./sharedStorage.ts";
import type { StateTokens } from "./stateTokens.ts";

const SCRIPT_HEADERS = { "content-type": "text/javascript; charset=utf-8", "cache-control": "no-store" };

const sendScript = (res: http.ServerResponse, body?: string) => {
  res.writeHead(200, SCRIPT_HEADERS);
  res.end(body);
};

const readBody = (req: http.IncomingMessage, limit: number): Promise<string | undefined> =>
  new Promise((resolve) => {
    const chunks: Buffer[] = [];
    let size = 0;
    req.on("data", (chunk: Buffer) => {
      size += chunk.length;
      if (size <= limit) chunks.push(chunk);
    });
    req.on("end", () => resolve(size > limit ? undefined : Buffer.concat(chunks).toString("utf8")));
    req.on("error", () => resolve(undefined));
  });

const parsedJson = (text: string | undefined): unknown => {
  if (text === undefined) return undefined;
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
};

const withoutRealParam = (path: string): { readonly path: string; readonly real: boolean } => {
  const at = path.indexOf("?");
  if (at === -1) return { path, real: false };
  const parts = path.slice(at + 1).split("&");
  const kept = parts.filter((part) => part.split("=")[0] !== REAL_MODULE_PARAM);
  if (kept.length === parts.length) return { path, real: false };
  return { path: kept.length === 0 ? path.slice(0, at) : `${path.slice(0, at)}?${kept.join("&")}`, real: true };
};

const ownPath = (path: string): boolean => path.startsWith("/__unframed/");

interface ScreenSession {
  holdsState: boolean;
  readonly writes: boolean;
  readonly screen?: string;
  pages: number;
}

interface OpenedPort {
  readonly port: number;
  readonly servers: ReadonlyArray<http.Server>;
}

interface OpenScreen {
  readonly session: ScreenSession;
  readonly opening: Promise<OpenedPort>;
}

export interface InstanceProxy {
  readonly port: number;
  readonly screenPort: (screen: string, preferred: number | undefined, holdsState: boolean) => Promise<number>;
  readonly releaseScreen: (screen: string) => Promise<void>;
  readonly picturePort: () => Promise<number>;
  readonly shown: () => ReadonlySet<string>;
  readonly close: () => Promise<void>;
}

const injecting = (tag: string): Transform => {
  const decoder = new StringDecoder("utf8");
  const injector = htmlInjector(tag);
  return new Transform({
    transform(chunk: Buffer, _encoding, callback) {
      callback(null, injector.push(decoder.write(chunk)));
    },
    flush(callback) {
      const rest = injector.push(decoder.end()) + injector.end();
      callback(null, rest === "" ? undefined : rest);
    },
  });
};

const decoded = (body: Readable, encoding: string): Readable | undefined => {
  if (encoding === "" || encoding === "identity") return body;
  const decoder = encoding === "gzip" || encoding === "x-gzip" ? zlib.createGunzip() : encoding === "br" ? zlib.createBrotliDecompress() : encoding === "deflate" ? zlib.createInflate() : undefined;
  return decoder === undefined ? undefined : pipeline(body, decoder, () => undefined);
};

const rawHead = (req: http.IncomingMessage, headers: Record<string, unknown>): string => {
  let head = `${req.method ?? "GET"} ${req.url ?? "/"} HTTP/1.1\r\n`;
  for (let index = 0; index < req.rawHeaders.length; index += 2) {
    const name = req.rawHeaders[index]!;
    const lower = name.toLowerCase();
    const value = lower === "origin" || lower === "host" ? String(headers[lower]) : req.rawHeaders[index + 1];
    head += `${name}: ${value}\r\n`;
  }
  return `${head}\r\n`;
};

export interface CrossSiteStore {
  readonly names: ReadonlyArray<string>;
  readonly save: (names: ReadonlySet<string>) => void;
}

type ReadCrossSite = { readonly kind: "read"; readonly names: ReadonlyArray<string> } | { readonly kind: "corrupt" | "missing" | "unreadable" };

const readCrossSite = (path: string): Promise<ReadCrossSite> =>
  readFile(path, "utf8").then(
    (text): ReadCrossSite => {
      try {
        return { kind: "read", names: crossSiteCookieNames(JSON.parse(text)) };
      } catch {
        return { kind: "corrupt" };
      }
    },
    (error: NodeJS.ErrnoException): ReadCrossSite => ({ kind: error.code === "ENOENT" ? "missing" : "unreadable" }),
  );

const cookieNamesText = (names: Iterable<string>) => `${JSON.stringify([...names].sort())}\n`;

const movedCrossSite = async (path: string, earlier: string): Promise<ReadonlyArray<string>> => {
  const found = await readCrossSite(earlier);
  if (found.kind === "unreadable" || found.kind === "missing") return [];
  const names = found.kind === "read" ? found.names : [];
  const moved = names.length === 0 || (await writeFile(path, cookieNamesText(names)).then(() => true, () => false));
  if (moved) await rm(earlier, { force: true }).catch(() => undefined);
  return names;
};

export const savedCrossSite = async (worktree: string): Promise<CrossSiteStore> => {
  const path = join(await worktreeGitDir(worktree), "unframed-cross-site-cookies.json");
  const current = await readCrossSite(path);
  const names = current.kind === "read" ? current.names : await movedCrossSite(path, join(worktree, ".unframed/cross-site-cookies.json"));
  let writing: Promise<void> = Promise.resolve();
  const save = (next: ReadonlySet<string>) => {
    const text = cookieNamesText(next);
    writing = writing.then(() => writeFile(path, text)).catch(() => undefined);
  };
  return { names, save };
};

export const startInstanceProxy = async (input: {
  readonly upstreamPort: number;
  readonly preferredPort?: number | null;
  readonly states: StateTokens;
  readonly mocks?: MockFiles | undefined;
  readonly frozen?: ((id: string) => Promise<FrozenState | undefined>) | undefined;
  readonly crossSite: CrossSiteStore;
  readonly storage?: SharedStorage | undefined;
  readonly parked?: ((screen: string) => void) | undefined;
}): Promise<InstanceProxy> => {
  const upstreamPort = input.upstreamPort;
  const bridge = screenBridgeSource();
  const stateReader = stateReaderSource();
  let upstreamHost: string | undefined;

  const hostFor = async (): Promise<string> => {
    if (upstreamHost !== undefined) return upstreamHost;
    const host = await listeningHost(upstreamPort);
    if (host === undefined) return "127.0.0.1";
    upstreamHost = host;
    return host;
  };

  const forget = (error: NodeJS.ErrnoException) => {
    if (error.code === "ECONNREFUSED") upstreamHost = undefined;
  };

  const sockets = new WeakMap<http.Server, Set<net.Socket>>();
  let crossSite: ReadonlySet<string> = new Set(input.crossSite.names);

  const storageWrite = (req: http.IncomingMessage, res: http.ServerResponse, storage: SharedStorage) => {
    const writing = readBody(req, STORAGE_BODY_LIMIT).then(async (text) => {
      const write = storageWriteOf(parsedJson(text));
      if (write !== undefined) await storage.receive(write);
      res.writeHead(write === undefined ? 400 : 204);
      res.end();
    });
    storage.track(writing);
  };

  const storageEvents = (req: http.IncomingMessage, res: http.ServerResponse, storage: SharedStorage, screen: ScreenSession) => {
    const client = new URLSearchParams((req.url ?? "").split("?")[1] ?? "").get("client") ?? "";
    screen.pages += 1;
    res.writeHead(200, { "content-type": "text/event-stream; charset=utf-8", "cache-control": "no-store" });
    res.write(": shared\n\n");
    let closed = false;
    const subscribed = storage.subscribe(client, (event) => {
      if (!closed) res.write(event.kind === "reset" ? storageResetText(event.entries) : storageEventText(event.write));
    });
    res.on("close", () => {
      closed = true;
      void subscribed.then((unsubscribe) => unsubscribe());
      screen.pages -= 1;
      if (screen.pages === 0 && screen.screen !== undefined) input.parked?.(screen.screen);
    });
  };

  const onRequest = (screen: ScreenSession | undefined) => (req: http.IncomingMessage, res: http.ServerResponse) => {
    res.setHeader("origin-agent-cluster", ORIGIN_KEYED);
    const decision = loopbackGuard({ origin: rewritesOrigin(req.url ?? "/", false) || ownPath(req.url ?? "/") ? req.headers.origin : undefined, host: req.headers.host });
    if (!decision.allowed) {
      res.writeHead(decision.status, { "content-type": "text/plain; charset=utf-8" });
      res.end(decision.error);
      return;
    }
    const asked = req.url ?? "/";
    const pathname = asked.split("?")[0]!;
    const storage = screen !== undefined && !screen.holdsState && sharesStorage(req.headers["sec-fetch-site"]) ? input.storage : undefined;
    const writes = storage !== undefined && screen?.writes === true ? storage : undefined;
    if (pathname === BRIDGE_PATH) {
      const restore = new URLSearchParams(asked.slice(BRIDGE_PATH.length + 1)).get("restore");
      void Promise.all([
        restore === null || input.frozen === undefined ? undefined : input.frozen(restore).catch(() => undefined),
        input.mocks?.runtime().catch(() => "") ?? "",
        storage?.settled().then(() => ({ client: writes?.reserve(), entries: storage.snapshot() })),
      ]).then(([frozen, mocks, shared]) =>
        sendScript(res, [shared === undefined ? "" : storageSeedSource(shared.entries), stateReader, frozen === undefined ? "" : restorePrefix(frozen), mocks, bridge, shared?.client === undefined ? "" : storageSyncSource(shared.client)].join("")),
      );
      return;
    }
    if (pathname === STORAGE_PATH || pathname === STORAGE_EVENTS_PATH) {
      if (writes !== undefined && pathname === STORAGE_PATH && req.method === "POST") storageWrite(req, res, writes);
      else if (writes !== undefined && screen !== undefined && pathname === STORAGE_EVENTS_PATH && req.method === "GET") storageEvents(req, res, writes, screen);
      else {
        res.writeHead(404);
        res.end();
      }
      return;
    }
    const mocks = input.mocks;
    if (mocks !== undefined && pathname === MOCKS_SOURCE_PATH) {
      void mocks.source().catch(() => "").then((source) => sendScript(res, source));
      return;
    }
    if (mocks !== undefined && pathname === MOCKS_LOG_PATH && req.method === "POST") {
      void readBody(req, MOCKS_LOG_BYTES).then((text) => {
        mocks.note(mockLogEntries(parsedJson(text)));
        res.writeHead(204);
        res.end();
      });
      return;
    }
    if (mocks !== undefined && pathname === MOCKS_RECORD_PATH && req.method === "POST") {
      void readBody(req, MOCKS_RECORD_BYTES).then((text) => {
        const settings = mocks.recording()?.settings;
        if (settings !== undefined) mocks.recorded(recordedExchanges(parsedJson(text), { pageOrigin: `http://${req.headers.host}`, origins: settings.origins }));
        res.writeHead(204);
        res.end();
      });
      return;
    }
    const real = withoutRealParam(asked);
    if (mocks !== undefined && !real.real && (req.method === "GET" || req.method === "HEAD")) {
      void mocks.module(pathname).then((replacement) => {
        if (replacement === undefined) forward(req, res, asked);
        else sendScript(res, req.method === "HEAD" ? undefined : replacement);
      }, () => forward(req, res, asked));
      return;
    }
    forward(req, res, real.path);
  };

  const seededCookies = async (token: string | undefined, restore: string | undefined): Promise<ReadonlyArray<SeededCookie> | undefined> => {
    const frozen = restore === undefined || input.frozen === undefined ? undefined : await input.frozen(restore).catch(() => undefined);
    const seed = Object.entries((token === undefined ? undefined : input.states.peek(token)?.seed?.cookies) ?? {}).map(([name, value]) => ({ name, value }));
    const cookies = new Map([...(frozen?.cookies ?? []), ...seed].map((cookie) => [cookie.name, cookie] as const));
    return cookies.size === 0 ? undefined : [...cookies.values()];
  };

  const forward = (req: http.IncomingMessage, res: http.ServerResponse, asked: string) => {
    const { path: withoutState, token } = takeStateParam(asked);
    const { path, restore } = takeUnframedParams(withoutState);
    const proxyOrigin = `http://${req.headers.host}`;
    void Promise.all([hostFor(), seededCookies(token, restore)]).then(([host, cookies]) => {
      const headers = upstreamRequestHeaders(req.headers, { path, upgrade: false, method: req.method, crossSite });
      if (cookies !== undefined) headers.cookie = seededCookieHeader(headers.cookie, cookies);
      const upstream = http.request({ host, port: upstreamPort, method: req.method, path, headers: headers as http.OutgoingHttpHeaders, setHost: false }, (answer) => {
        if (res.destroyed) {
          answer.resume();
          return;
        }
        const rewritten = proxiedResponseHeaders(answer.headers, { upstreamPort, proxyOrigin });
        const changed = nextCrossSite(crossSite, rewritten.crossSite);
        if (changed !== undefined) {
          crossSite = changed;
          input.crossSite.save(changed);
        }
        const out = rewritten.headers as http.OutgoingHttpHeaders;
        if (cookies !== undefined) out["set-cookie"] = [...[out["set-cookie"] ?? []].flat().map(String), ...seededSetCookies(cookies)];
        const status = answer.statusCode ?? 502;
        const location = out.location;
        const redirected = status >= 300 && status < 400 && typeof location === "string";
        if (redirected) out.location = carryUnframedParams(location, `${proxyOrigin}${path}`, asked);
        const carried = token !== undefined && redirected;
        const isHtml = /text\/html/i.test(String(answer.headers["content-type"] ?? ""));
        const body = isHtml && req.method !== "HEAD" && status !== 204 && status !== 304 ? decoded(answer, String(answer.headers["content-encoding"] ?? "").toLowerCase()) : undefined;
        if (body === undefined) {
          res.writeHead(status, out);
          answer.pipe(res);
          return;
        }
        delete out["content-length"];
        delete out["content-encoding"];
        res.writeHead(status, out);
        const state = token === undefined || carried ? undefined : input.states.take(token);
        pipeline(body, injecting(`${state === undefined ? "" : stateBlock(state)}${bridgeTag(rewritten.nonce, restore)}`), res, () => undefined);
      });
      upstream.on("error", (error: NodeJS.ErrnoException) => {
        forget(error);
        if (!res.headersSent) res.writeHead(502, { "content-type": "text/plain; charset=utf-8" });
        res.end(`The dev server did not answer: ${error.code ?? error.message}`);
      });
      req.pipe(upstream);
    });
  };

  const mockEvents = (req: http.IncomingMessage, socket: net.Socket, mocks: MockFiles) => {
    const accept = createHash("sha1").update(`${req.headers["sec-websocket-key"] ?? ""}258EAFA5-E914-47DA-95CA-C5AB0DC85B11`).digest("base64");
    socket.write(`HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n\r\n`);
    const stop = mocks.subscribe(() => {
      const payload = Buffer.from("changed");
      if (!socket.destroyed) socket.write(Buffer.concat([Buffer.from([0x81, payload.length]), payload]));
    });
    socket.on("data", (chunk: Buffer) => {
      if (chunk.length > 0 && (chunk[0]! & 0x0f) === 0x8) socket.end(Buffer.from([0x88, 0]));
    });
    socket.on("close", stop);
  };

  const onUpgrade = (req: http.IncomingMessage, socket: net.Socket, head: Buffer) => {
    socket.on("error", () => socket.destroy());
    const decision = loopbackGuard({ origin: req.headers.origin, host: req.headers.host });
    if (!decision.allowed) {
      socket.end(`HTTP/1.1 ${decision.status} Forbidden\r\nConnection: close\r\n\r\n`);
      return;
    }
    if (input.mocks !== undefined && (req.url ?? "/").split("?")[0] === MOCKS_EVENTS_PATH) {
      mockEvents(req, socket, input.mocks);
      return;
    }
    const headers = upstreamRequestHeaders(req.headers, { path: req.url ?? "/", upgrade: true });
    void hostFor().then((host) => {
      const upstream = net.connect({ host, port: upstreamPort }, () => {
        upstream.write(rawHead(req, headers));
        if (head.length > 0) upstream.write(head);
        upstream.pipe(socket);
        socket.pipe(upstream);
      });
      upstream.on("error", (error: NodeJS.ErrnoException) => {
        forget(error);
        socket.destroy();
      });
      socket.on("close", () => upstream.destroy());
      upstream.on("close", () => socket.destroy());
    });
  };

  const make = (screen: ScreenSession | undefined) => () => {
    const server = http.createServer(onRequest(screen));
    const open = new Set<net.Socket>();
    sockets.set(server, open);
    server.on("upgrade", onUpgrade);
    server.on("connection", (socket) => {
      open.add(socket);
      socket.once("close", () => open.delete(socket));
    });
    return server;
  };

  const shut = (closing: ReadonlyArray<http.Server>): Promise<unknown> => {
    const closed = closing.map((server) => new Promise<void>((resolve) => server.close(() => resolve())));
    for (const server of closing) {
      for (const socket of sockets.get(server) ?? []) socket.destroy();
      sockets.delete(server);
    }
    return Promise.all(closed);
  };

  const { port, servers } = await listenBothLoopbacks(make(undefined), input.preferredPort ?? 0);
  const screens = new Map<string, OpenScreen>();
  let closing = false;

  const screenPort = (screen: string, preferred: number | undefined, holdsState: boolean): Promise<number> => {
    const known = screens.get(screen);
    if (known !== undefined) {
      known.session.holdsState = holdsState;
      return known.opening.then((opened) => opened.port);
    }
    const session: ScreenSession = { holdsState, writes: true, screen, pages: 0 };
    const opening: Promise<OpenedPort> = listenBothLoopbacks(make(session), preferred ?? 0).then((opened) => {
      if (closing || screens.get(screen)?.opening !== opening) {
        void shut(opened.servers);
        throw new Error("the proxy closed");
      }
      return opened;
    });
    screens.set(screen, { session, opening });
    opening.catch(() => {
      if (screens.get(screen)?.opening === opening) screens.delete(screen);
    });
    return opening.then((opened) => opened.port);
  };

  const releaseScreen = async (screen: string) => {
    const known = screens.get(screen);
    if (known === undefined) return;
    screens.delete(screen);
    const opened = await known.opening.catch(() => undefined);
    if (opened !== undefined) await shut(opened.servers);
  };

  let pictures: Promise<OpenedPort> | undefined;

  const picturePort = (): Promise<number> => {
    if (pictures === undefined) {
      const opening = listenBothLoopbacks(make({ holdsState: false, writes: false, pages: 0 }), 0).then((opened) => {
        if (!closing) return opened;
        void shut(opened.servers);
        throw new Error("the proxy closed");
      });
      pictures = opening;
      opening.catch(() => {
        if (pictures === opening) pictures = undefined;
      });
    }
    return pictures.then((opened) => opened.port);
  };

  const close = async () => {
    closing = true;
    const openings = [...screens.values()].map((each) => each.opening);
    const opened = await Promise.allSettled(pictures === undefined ? openings : [...openings, pictures]);
    await shut([...servers, ...opened.flatMap((each) => (each.status === "fulfilled" ? each.value.servers : []))]);
  };

  const shown = () => new Set([...screens].filter(([, open]) => open.session.pages > 0).map(([screen]) => screen));

  return { port, screenPort, releaseScreen, picturePort, shown, close };
};
