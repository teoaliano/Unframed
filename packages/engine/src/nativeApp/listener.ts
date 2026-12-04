import http from "node:http";
import type { Duplex } from "node:stream";
import { NATIVE_APP_ORIGIN, NATIVE_KEY_HEADER, NATIVE_KEY_PROTOCOL, type NativeHello } from "@unframed/contracts";
import { internalErrorMessage, NATIVE_HOST_PATH, NATIVE_PAIR_FIRST, nativeGuard } from "@unframed/domain";
import type { Route, UpgradeRoute } from "../http/api.ts";
import { HttpBodyError } from "../http/body.ts";
import { refuseUpgrade } from "../http/guard.ts";
import { NOT_FOUND, notFound, sendError } from "../http/respond.ts";
import { markDeviceRequest, type DeviceScope } from "../ipad/deviceSockets.ts";
import { listenLoopback } from "../listen.ts";
import { errorText, logError, stackText } from "../log.ts";

export const HELLO_PATH = "/api/native/hello";
export const PAIR_PATH = "/api/native/pair";

export interface NativeAuth {
  readonly resolve: (key: string) => { readonly id: string } | undefined;
  readonly touch: (id: string) => void;
  readonly verifyPath: (path: string, token: string) => { readonly id: string } | undefined;
  readonly pair: (body: unknown) => Promise<{ readonly status: number; readonly body: unknown }>;
  readonly hello: () => NativeHello;
}

export interface NativeListenerOptions {
  readonly machine: () => string;
  readonly httpsPort: number;
  readonly auth: NativeAuth;
  readonly routes: ReadonlyArray<Route>;
  readonly upgrades: ReadonlyArray<UpgradeRoute>;
  readonly hostPage: () => { readonly html: string; readonly csp: string };
  readonly anyPort: boolean;
}

export interface NativeListener {
  readonly port: number;
  readonly stop: () => void;
}

const sendJson = (res: http.ServerResponse, status: number, body: unknown): void => {
  const text = JSON.stringify(body);
  res.writeHead(status, {
    "content-type": "application/json; charset=utf-8",
    "content-length": Buffer.byteLength(text),
    "cache-control": "no-store",
    "x-content-type-options": "nosniff",
  });
  res.end(text);
};

const readJson = async (req: http.IncomingMessage, limit = 4096): Promise<unknown> => {
  const chunks: Buffer[] = [];
  let total = 0;
  for await (const chunk of req as AsyncIterable<Buffer>) {
    total += chunk.length;
    if (total > limit) {
      req.resume();
      throw new HttpBodyError(413, "That request is too large.");
    }
    chunks.push(chunk);
  }
  try {
    return JSON.parse(Buffer.concat(chunks).toString("utf8"));
  } catch {
    throw new HttpBodyError(400, "That request is not JSON.");
  }
};

const headerKey = (req: http.IncomingMessage): string | undefined => {
  const value = req.headers[NATIVE_KEY_HEADER];
  return typeof value === "string" ? value.trim() : undefined;
};

const protocolKey = (req: http.IncomingMessage): string | undefined => {
  const offered = req.headers["sec-websocket-protocol"];
  if (typeof offered !== "string") return undefined;
  for (const part of offered.split(",")) {
    const value = part.trim();
    if (value.startsWith(NATIVE_KEY_PROTOCOL)) return value.slice(NATIVE_KEY_PROTOCOL.length);
  }
  return undefined;
};

export const startNativeListener = async (
  options: NativeListenerOptions,
): Promise<{ readonly ok: true; readonly listener: NativeListener } | { readonly ok: false; readonly error: string }> => {
  const guard = (req: http.IncomingMessage) =>
    nativeGuard({ host: req.headers.host, origin: req.headers.origin, machine: options.machine(), httpsPort: options.httpsPort, anyPort: options.anyPort });

  const handle = async (req: http.IncomingMessage, res: http.ServerResponse): Promise<void> => {
    const decision = guard(req);
    if (!decision.allowed) {
      sendError(res, decision.status, decision.error);
      return;
    }
    const url = new URL(req.url ?? "/", `https://${options.machine()}`);
    if (url.pathname === HELLO_PATH && (req.method === "GET" || req.method === "HEAD")) {
      sendJson(res, 200, options.auth.hello());
      return;
    }
    if (url.pathname === PAIR_PATH && req.method === "POST") {
      const answer = await options.auth.pair(await readJson(req));
      sendJson(res, answer.status, answer.body);
      return;
    }
    if (url.pathname === NATIVE_HOST_PATH && (req.method === "GET" || req.method === "HEAD")) {
      const page = options.hostPage();
      res.writeHead(200, {
        "content-type": "text/html; charset=utf-8",
        "content-length": Buffer.byteLength(page.html),
        "content-security-policy": page.csp,
        "cache-control": "no-store",
        "x-content-type-options": "nosniff",
        "referrer-policy": "no-referrer",
      });
      res.end(req.method === "HEAD" ? undefined : page.html);
      return;
    }
    const key = headerKey(req);
    const token = url.searchParams.get("t");
    const device =
      key !== undefined
        ? options.auth.resolve(key)
        : token !== null && (req.method === "GET" || req.method === "HEAD")
          ? options.auth.verifyPath(url.pathname, token)
          : undefined;
    if (device === undefined) {
      sendError(res, 401, NATIVE_PAIR_FIRST);
      return;
    }
    options.auth.touch(device.id);
    markDeviceRequest(req, device.id, "native-key");
    for (const route of options.routes) {
      if (await route(req, res, url)) return;
    }
    notFound(res);
  };

  const server = http.createServer((req, res) => {
    void handle(req, res).catch((error: unknown) => {
      if (error instanceof HttpBodyError && !res.headersSent) {
        sendError(res, error.status, error.message);
        return;
      }
      logError(`native ${req.method} ${req.url} failed: ${stackText(error)}`);
      if (res.headersSent) res.destroy();
      else sendError(res, 500, internalErrorMessage(errorText(error)));
    });
  });

  server.on("upgrade", (req: http.IncomingMessage, socket: Duplex, head: Buffer) => {
    const decision = guard(req);
    if (!decision.allowed) {
      refuseUpgrade(socket, decision.status, decision.error);
      return;
    }
    const fromPage = protocolKey(req);
    const key = fromPage ?? headerKey(req);
    const scope: DeviceScope = fromPage !== undefined ? "native-page" : "native-key";
    if (scope === "native-page" && req.headers.origin?.trim().toLowerCase() !== NATIVE_APP_ORIGIN) {
      refuseUpgrade(socket, 403, "Only the Unframed app may call this machine.");
      return;
    }
    const device = key === undefined ? undefined : options.auth.resolve(key);
    if (device === undefined) {
      refuseUpgrade(socket, 401, NATIVE_PAIR_FIRST);
      return;
    }
    options.auth.touch(device.id);
    markDeviceRequest(req, device.id, scope);
    const url = new URL(req.url ?? "/", `https://${options.machine()}`);
    for (const route of options.upgrades) {
      if (route(req, socket, head, url)) return;
    }
    refuseUpgrade(socket, 404, NOT_FOUND);
  });

  try {
    const port = await listenLoopback(server, 0);
    return {
      ok: true,
      listener: {
        port,
        stop: () => {
          server.close();
          server.closeIdleConnections();
          server.closeAllConnections();
        },
      },
    };
  } catch (error) {
    server.close();
    return { ok: false, error: errorText(error) };
  }
};
