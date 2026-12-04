import http from "node:http";
import { NATIVE_APP_ORIGIN, NATIVE_PREVIEW_HTTPS_PORT } from "@unframed/contracts";
import { nativeAddress, nativeHost } from "@unframed/domain";
import { refuseUpgrade } from "../http/guard.ts";
import { servePreviews, signedPreviewPath } from "../http/signedPreview.ts";
import { listenLoopback } from "../listen.ts";
import { errorText } from "../log.ts";

export const devicePreviewBase = (machine: string, token: string, project: string): string =>
  `${nativeAddress(machine, NATIVE_PREVIEW_HTTPS_PORT)}${signedPreviewPath(token, project)}`;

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
  const rules = () => {
    const machine = options.machine().toLowerCase();
    return {
      hostAllowed: (host: string) =>
        host === nativeHost(machine, NATIVE_PREVIEW_HTTPS_PORT).toLowerCase() ||
        (options.anyPort && host.startsWith(`${machine}:`) && /^\d+$/.test(host.slice(machine.length + 1))),
      wrongHost: `Open previews at ${nativeAddress(options.machine(), NATIVE_PREVIEW_HTTPS_PORT)}.`,
      parents: devicePreviewParents(options.machine()),
      verify: options.verify,
    };
  };

  const server = http.createServer({ requireHostHeader: false }, servePreviews(options.outputDir, rules));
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
