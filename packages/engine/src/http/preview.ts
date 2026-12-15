import { createReadStream } from "node:fs";
import { stat } from "node:fs/promises";
import http from "node:http";
import { basename, dirname, join } from "node:path";
import { pipeline } from "node:stream/promises";
import { COMPONENT_HELPER_FILE, LIVE_CHECK_FILE, LIVE_VIEWER_FILE, loopbackGuard, projectSlug } from "@unframed/domain";
import { BRIDGE_FILE, EDIT_BRIDGE_FILE, ensureBridge, ensureComponentHelper, ensureCompiledComponent, ensureLiveViewer } from "../artifacts/artifactStore.ts";
import { NOT_FOUND } from "./respond.ts";
import { guardUpgrade, refuseUpgrade } from "./guard.ts";

const PREVIEW_CSP_BASE =
  "default-src 'none'; img-src 'self' data: blob:; media-src 'self' data: blob:; font-src 'self' data:; style-src 'self' 'unsafe-inline'; script-src 'self' 'unsafe-inline'; frame-src 'self'; connect-src 'none'; form-action 'none'; base-uri 'none'; object-src 'none'; frame-ancestors";

const PREVIEW_CSP = `${PREVIEW_CSP_BASE} http://localhost:* http://127.0.0.1:*`;

export const previewCsp = (ancestors: ReadonlyArray<string>): string => `${PREVIEW_CSP_BASE} ${ancestors.join(" ")}`;

export interface PreviewAccess {
  readonly check: (req: http.IncomingMessage) => { readonly ok: true; readonly path: string } | { readonly ok: false; readonly status: 403 | 404; readonly body: string };
  readonly csp: string;
  readonly bridge?: () => string;
}

const loopbackAccess: PreviewAccess = {
  check: (req) => {
    const guard = loopbackGuard({ host: req.headers.host, origin: req.headers.origin });
    return guard.allowed ? { ok: true, path: (req.url ?? "").split(/[?#]/, 1)[0] ?? "" } : { ok: false, status: 403, body: guard.error };
  },
  csp: PREVIEW_CSP,
};

const CONTENT_TYPES: Readonly<Record<string, string>> = {
  html: "text/html; charset=utf-8",
  js: "text/javascript; charset=utf-8",
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  webp: "image/webp",
  gif: "image/gif",
  svg: "image/svg+xml",
  mp4: "video/mp4",
  webm: "video/webm",
  mov: "video/quicktime",
  mp3: "audio/mpeg",
  wav: "audio/wav",
  woff: "font/woff",
  woff2: "font/woff2",
};

const FILE_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,200}$/;
const ROUTE = /^\/p\/([^/]+)\/([^/]+)$/;

type PreviewResolution =
  | { readonly kind: "file"; readonly project: string; readonly file: string; readonly contentType: string }
  | { readonly kind: "refused"; readonly status: 403 | 404; readonly body: string };

const notFound: PreviewResolution = { kind: "refused", status: 404, body: "not found" };

const decode = (segment: string): string | undefined => {
  try {
    return decodeURIComponent(segment);
  } catch {
    return undefined;
  }
};

const resolvePreview = (req: http.IncomingMessage, access: PreviewAccess): PreviewResolution => {
  const checked = access.check(req);
  if (!checked.ok) return { kind: "refused", status: checked.status, body: checked.body };
  if (req.method !== "GET" && req.method !== "HEAD") return notFound;
  const path = checked.path;
  const match = ROUTE.exec(path);
  if (!match) return notFound;
  const project = decode(match[1]!);
  const file = decode(match[2]!);
  if (project === undefined || file === undefined) return notFound;
  const slug = projectSlug(project);
  if (slug === "" || !FILE_NAME.test(file)) return notFound;
  const dot = file.lastIndexOf(".");
  const contentType = dot < 0 ? undefined : CONTENT_TYPES[file.slice(dot + 1).toLowerCase()];
  if (contentType === undefined) return notFound;
  return { kind: "file", project: slug, file, contentType };
};

const MISSING_PAGE = `<!doctype html><html><head><meta charset="utf-8"></head><body style="margin:0;padding:24px;font:13px system-ui, sans-serif;color:#6b6b6b;background:#ffffff">This file is no longer in the project.</body></html>`;

const refuse = (res: http.ServerResponse, status: number, body: string, head: boolean, type = "text/plain; charset=utf-8") => {
  res.writeHead(status, {
    "content-type": type,
    "content-length": Buffer.byteLength(body),
    "cache-control": "no-store",
    "x-content-type-options": "nosniff",
  });
  res.end(head ? undefined : body);
};

const etagOf = (size: number, mtimeMs: number) => `"${size.toString(16)}-${Math.floor(mtimeMs).toString(16)}"`;

const COMPILED_SUFFIX = ".component.js";

export const previewHandler =
  (outputDir: () => Promise<string>, access: PreviewAccess = loopbackAccess) =>
  async (req: http.IncomingMessage, res: http.ServerResponse): Promise<void> => {
    const head = req.method === "HEAD";
    const resolved = resolvePreview(req, access);
    if (resolved.kind === "refused") return refuse(res, resolved.status, resolved.body, head);
    if (access.bridge !== undefined && resolved.file === BRIDGE_FILE) {
      const source = access.bridge();
      res.writeHead(200, {
        "content-security-policy": access.csp,
        "cross-origin-resource-policy": "same-origin",
        "x-content-type-options": "nosniff",
        "referrer-policy": "no-referrer",
        "cache-control": "no-cache",
        "content-type": resolved.contentType,
        "content-length": Buffer.byteLength(source),
      });
      res.end(head ? undefined : source);
      return;
    }
    let path: string;
    try {
      path = join(await outputDir(), resolved.project, resolved.file);
    } catch {
      return refuse(res, 404, "not found", head);
    }
    const name = basename(path);
    const refresh =
      name === BRIDGE_FILE || name === EDIT_BRIDGE_FILE ? ensureBridge : name === COMPONENT_HELPER_FILE ? ensureComponentHelper : name === LIVE_VIEWER_FILE || name === LIVE_CHECK_FILE ? ensureLiveViewer : undefined;
    const folderExists = (await stat(dirname(path)).catch(() => undefined))?.isDirectory() ?? false;
    if (refresh !== undefined && folderExists) await refresh(dirname(path)).catch(() => undefined);
    if (folderExists && name.endsWith(COMPILED_SUFFIX) && !(await stat(path).catch(() => undefined))?.isFile()) {
      await ensureCompiledComponent(dirname(path), name).catch(() => false);
    }
    const info = await stat(path).catch(() => undefined);
    if (!info?.isFile()) {
      if (info === undefined && folderExists && name.endsWith(".html")) return refuse(res, 404, MISSING_PAGE, head, "text/html; charset=utf-8");
      return refuse(res, 404, "not found", head);
    }
    const etag = etagOf(info.size, info.mtimeMs);
    const headers: http.OutgoingHttpHeaders = {
      "content-security-policy": access.csp,
      "cross-origin-resource-policy": "same-origin",
      "x-content-type-options": "nosniff",
      "referrer-policy": "no-referrer",
      "cache-control": "no-cache",
      etag,
      "content-type": resolved.contentType,
    };
    if (req.headers["if-none-match"] === etag) {
      res.writeHead(304, headers);
      res.end();
      return;
    }
    res.writeHead(200, { ...headers, "content-length": info.size });
    if (head || info.size === 0) {
      res.end();
      return;
    }
    await pipeline(createReadStream(path), res).catch(() => res.destroy());
  };

const listenOn = (server: http.Server, host: string, port: number): Promise<number> =>
  new Promise((resolve, reject) => {
    const onError = (error: Error) => {
      server.off("listening", onListening);
      reject(error);
    };
    const onListening = () => {
      server.off("error", onError);
      const address = server.address();
      if (address === null || typeof address === "string") reject(new Error("The listener has no port."));
      else resolve(address.port);
    };
    server.once("error", onError);
    server.once("listening", onListening);
    server.listen({ port, host, exclusive: true });
  });

const NO_IPV6 = new Set(["EADDRNOTAVAIL", "EAFNOSUPPORT", "EINVAL"]);

interface PreviewOrigin {
  readonly port: number;
  readonly taken: number | undefined;
  readonly stopListening: () => void;
  readonly closeAllConnections: () => void;
}

export const startPreviewOrigin = async (outputDir: () => Promise<string>, wanted: number): Promise<PreviewOrigin> => {
  const make = () => {
    const server = http.createServer({ requireHostHeader: false }, (req, res) => {
      void previewHandler(outputDir)(req, res).catch(() => {
        if (!res.headersSent) refuse(res, 404, "not found", req.method === "HEAD");
        else res.destroy();
      });
    });
    server.on("upgrade", (req, socket) => {
      if (guardUpgrade(req, socket)) refuseUpgrade(socket, 404, NOT_FOUND);
    });
    return server;
  };
  let fixed = wanted !== 0;
  for (let attempt = 0; ; attempt++) {
    const v4 = make();
    const port = await listenOn(v4, "127.0.0.1", fixed ? wanted : 0).catch((error: unknown) => {
      if (fixed) return undefined;
      throw error;
    });
    if (port === undefined) {
      fixed = false;
      continue;
    }
    const v6 = make();
    const both = await listenOn(v6, "::1", port).then(
      () => true,
      (error: NodeJS.ErrnoException) => {
        if (NO_IPV6.has(error.code ?? "")) return false;
        if (fixed || attempt < 5) return undefined;
        return false;
      },
    );
    if (both === undefined) {
      v4.close();
      fixed = false;
      continue;
    }
    const servers = both ? [v4, v6] : [v4];
    return {
      port,
      taken: wanted !== 0 && port !== wanted ? wanted : undefined,
      stopListening: () => {
        for (const server of servers) {
          server.close();
          server.closeIdleConnections();
        }
      },
      closeAllConnections: () => {
        for (const server of servers) server.closeAllConnections();
      },
    };
  }
};
