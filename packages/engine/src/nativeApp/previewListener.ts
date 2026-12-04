import http from "node:http";
import { NATIVE_APP_ORIGIN, NATIVE_PREVIEW_HTTPS_PORT } from "@unframed/contracts";
import { dialsBridgeSource, nativeAddress, nativeHost } from "@unframed/domain";
import { previewCsp, previewHandler, type PreviewAccess } from "../http/preview.ts";
import { refuseUpgrade } from "../http/guard.ts";
import { listenLoopback } from "../listen.ts";
import { errorText } from "../log.ts";

const ROUTE = /^\/t\/([^/]+)(\/p\/([^/]+)\/[^/]+)$/;

export const previewPrefix = (project: string): string => `/p/${encodeURIComponent(project)}/`;

export const devicePreviewUrl = (machine: string, token: string, project: string, file: string): string =>
  `${nativeAddress(machine, NATIVE_PREVIEW_HTTPS_PORT)}/t/${token}${previewPrefix(project)}${encodeURIComponent(file)}`;

export interface NativePreviewOptions {
  readonly machine: () => string;
  readonly outputDir: () => Promise<string>;
  readonly verify: (prefix: string, token: string) => boolean;
  readonly anyPort: boolean;
}

export interface NativePreviewListener {
  readonly port: number;
  readonly stop: () => void;
}

export const devicePreviewParents = (machine: string): string[] => [nativeAddress(machine), NATIVE_APP_ORIGIN];

export const startNativePreviewListener = async (
  options: NativePreviewOptions,
): Promise<{ readonly ok: true; readonly listener: NativePreviewListener } | { readonly ok: false; readonly error: string }> => {
  const access = (): PreviewAccess => {
    const machine = options.machine();
    return {
      check: (req) => {
        const host = req.headers.host?.trim().toLowerCase() ?? "";
        const anyPortMatch = options.anyPort && host.startsWith(`${machine.toLowerCase()}:`) && /^\d+$/.test(host.slice(machine.length + 1));
        if (host !== nativeHost(machine, NATIVE_PREVIEW_HTTPS_PORT).toLowerCase() && !anyPortMatch) {
          return { ok: false, status: 403, body: `Open previews at ${nativeAddress(machine, NATIVE_PREVIEW_HTTPS_PORT)}.` };
        }
        const path = (req.url ?? "").split(/[?#]/, 1)[0] ?? "";
        const match = ROUTE.exec(path);
        if (match === null) return { ok: false, status: 404, body: "not found" };
        let token: string;
        try {
          token = decodeURIComponent(match[1]!);
        } catch {
          return { ok: false, status: 404, body: "not found" };
        }
        if (!options.verify(`/p/${match[3]!}/`, token)) return { ok: false, status: 403, body: "This preview link has expired. Open it again from the app." };
        return { ok: true, path: match[2]! };
      },
      csp: previewCsp(devicePreviewParents(machine)),
      bridge: () => dialsBridgeSource(devicePreviewParents(machine)),
    };
  };

  const server = http.createServer({ requireHostHeader: false }, (req, res) => {
    void previewHandler(options.outputDir, access())(req, res).catch(() => {
      if (!res.headersSent) {
        res.writeHead(404, { "content-type": "text/plain; charset=utf-8" });
        res.end("not found");
      } else res.destroy();
    });
  });
  server.on("upgrade", (_req, socket) => refuseUpgrade(socket, 404, "not found"));
  try {
    const port = await listenLoopback(server, 0);
    return {
      ok: true,
      listener: {
        port,
        stop: () => {
          server.close();
          server.closeAllConnections();
        },
      },
    };
  } catch (error) {
    server.close();
    return { ok: false, error: errorText(error) };
  }
};
