import type http from "node:http";
import { dialsBridgeSource } from "@unframed/domain";
import { previewCsp, previewHandler, type PreviewAccess } from "./preview.ts";

const ROUTE = /^\/t\/([^/]+)(\/p\/([^/]+)\/[^/]+)$/;

export const previewPrefix = (project: string): string => `/p/${encodeURIComponent(project)}/`;

export const signedPreviewPath = (token: string, project: string): string => `/t/${token}${previewPrefix(project).slice(0, -1)}`;

export interface SignedPreviewRules {
  readonly hostAllowed: (host: string) => boolean;
  readonly wrongHost: string;
  readonly parents: ReadonlyArray<string>;
  readonly verify: (prefix: string, token: string) => boolean;
}

export const signedPreviewAccess = (rules: SignedPreviewRules): PreviewAccess => ({
  check: (req) => {
    const host = req.headers.host?.trim().toLowerCase() ?? "";
    if (!rules.hostAllowed(host)) return { ok: false, status: 403, body: rules.wrongHost };
    const path = (req.url ?? "").split(/[?#]/, 1)[0] ?? "";
    const match = ROUTE.exec(path);
    if (match === null) return { ok: false, status: 404, body: "not found" };
    let token: string;
    try {
      token = decodeURIComponent(match[1]!);
    } catch {
      return { ok: false, status: 404, body: "not found" };
    }
    if (!rules.verify(`/p/${match[3]!}/`, token)) return { ok: false, status: 403, body: "This preview link has expired. Open it again from the app." };
    return { ok: true, path: match[2]! };
  },
  csp: previewCsp([...rules.parents]),
  bridge: () => dialsBridgeSource([...rules.parents]),
});

export const servePreviews =
  (outputDir: () => Promise<string>, rules: () => SignedPreviewRules) =>
  (req: http.IncomingMessage, res: http.ServerResponse): void => {
    void previewHandler(outputDir, signedPreviewAccess(rules()))(req, res).catch(() => {
      if (!res.headersSent) {
        res.writeHead(404, { "content-type": "text/plain; charset=utf-8" });
        res.end("not found");
      } else res.destroy();
    });
  };
