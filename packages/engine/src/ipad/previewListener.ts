import https from "node:https";
import type { Socket } from "node:net";
import { deviceAddress, isPrivateAddress } from "@unframed/domain";
import { refuseUpgrade } from "../http/guard.ts";
import { servePreviews } from "../http/signedPreview.ts";
import { errorText } from "../log.ts";
import type { LeafMaterial } from "./certificates.ts";

export interface IpadPreviewOptions {
  readonly localName: string;
  readonly canvasPort: number;
  readonly certificates: LeafMaterial;
  readonly acceptLoopback: boolean;
  readonly outputDir: () => Promise<string>;
  readonly verify: (prefix: string, token: string) => boolean;
}

export interface IpadPreviewListener {
  readonly port: number;
  readonly update: (next: { readonly certificates: LeafMaterial; readonly localName: string }) => void;
  readonly stop: () => void;
}

const isLoopbackAddress = (ip: string): boolean => /^127\./.test(ip) || ip === "::1" || ip === "::ffff:127.0.0.1";

export const startIpadPreviewListener = async (
  options: IpadPreviewOptions,
): Promise<{ readonly ok: true; readonly listener: IpadPreviewListener } | { readonly ok: false; readonly error: string }> => {
  let localName = options.localName;
  let port = 0;
  const allowedAddress = (ip: string | undefined): boolean => ip !== undefined && (options.acceptLoopback ? isLoopbackAddress(ip) : isPrivateAddress(ip));

  const rules = () => ({
    hostAllowed: (host: string) => host === `${localName}:${port}`.toLowerCase(),
    wrongHost: `Open previews at ${deviceAddress(localName, port)}.`,
    parents: [deviceAddress(localName, options.canvasPort)],
    verify: options.verify,
  });

  const server = https.createServer(
    { key: options.certificates.leafKeyPem, cert: options.certificates.leafPem, requireHostHeader: false },
    servePreviews(options.outputDir, rules),
  );
  server.on("connection", (socket: Socket) => {
    if (!allowedAddress(socket.remoteAddress) || !allowedAddress(socket.localAddress)) socket.destroy();
  });
  server.on("upgrade", (_req, socket) => refuseUpgrade(socket, 404, "not found"));

  const listened = await new Promise<{ ok: true; port: number } | { ok: false; error: unknown }>((resolve) => {
    server.once("error", (error) => resolve({ ok: false, error }));
    server.listen({ port: 0, host: "0.0.0.0" }, () => {
      const address = server.address();
      resolve(address === null || typeof address === "string" ? { ok: false, error: new Error("no port") } : { ok: true, port: address.port });
    });
  });
  if (!listened.ok) {
    server.close();
    return { ok: false, error: errorText(listened.error) };
  }
  port = listened.port;
  return {
    ok: true,
    listener: {
      port,
      update: (next) => {
        localName = next.localName;
        server.setSecureContext({ key: next.certificates.leafKeyPem, cert: next.certificates.leafPem });
      },
      stop: () => {
        server.close();
        server.closeAllConnections();
      },
    },
  };
};
