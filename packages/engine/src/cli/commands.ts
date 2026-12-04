import { nativeAddress, nativeKindLabel, nativePairText, TAILSCALE_MISSING_LINE } from "@unframed/domain";
import QRCode from "qrcode";
import { connectToEngine, type EngineCalls } from "./engineCall.ts";

export interface CliIo {
  readonly out: (line: string) => void;
  readonly ask: (question: string) => Promise<string>;
  readonly run: (command: string, args: ReadonlyArray<string>) => Promise<{ ok: boolean; stdout: string; stderr: string }>;
  readonly latestVersion: () => Promise<string | undefined>;
  readonly version: string;
}

const withEngine = async <T>(dataDir: string, run: (engine: EngineCalls) => Promise<T>): Promise<T> => {
  const engine = await connectToEngine(dataDir);
  try {
    return await run(engine);
  } finally {
    engine.close();
  }
};

const seenText = (lastSeenAt: string | null): string => (lastSeenAt === null ? "never seen" : `last seen ${lastSeenAt.slice(0, 16).replace("T", " ")}`);

const providerLine = (status: { name: string; status: string }): string =>
  `${status.name}: ${status.status === "ready" ? "installed and signed in" : status.status === "signed_out" ? "installed, not signed in" : status.status === "not_installed" ? "not installed" : status.status.replace(/_/g, " ")}`;

export const OPERATOR_COMMAND = "sudo tailscale set --operator=$USER";

export const pair = (dataDir: string, io: CliIo) =>
  withEngine(dataDir, async (engine) => {
    const started = (await engine.call("native.pairStart")) as { code: string; machine: string; expiresAt: string };
    io.out(await QRCode.toString(nativePairText(started.machine, started.code), { type: "terminal", small: true }));
    io.out(`Machine: ${started.machine}`);
    io.out(`Code:    ${started.code}`);
    io.out("In the Unframed app, tap Scan code, or Type it in. The code works for 5 minutes.");
  });

export const devices = (dataDir: string, io: CliIo, args: ReadonlyArray<string>) =>
  withEngine(dataDir, async (engine) => {
    if (args[0] === "remove") {
      const id = args[1];
      if (id === undefined) throw new Error("Say which device: unframed devices remove <id>");
      await engine.call("native.revoke", { id });
      io.out("Removed. That device can no longer reach this machine.");
      return;
    }
    const { devices: list } = (await engine.call("native.devices")) as { devices: Array<{ id: string; name: string; kind: "iphone" | "ipad"; lastSeenAt: string | null }> };
    if (list.length === 0) {
      io.out("No paired devices. Pair one with: unframed pair");
      return;
    }
    for (const device of list) io.out(`${device.id}  ${device.name} (${nativeKindLabel(device.kind)}), ${seenText(device.lastSeenAt)}`);
  });

export const status = (dataDir: string, io: CliIo) =>
  withEngine(dataDir, async (engine) => {
    io.out(`Version: ${io.version}`);
    const native = (await engine.call("native.status")) as { tailscale: string; machine: string | null; listening: boolean; funnel: boolean };
    io.out(native.machine !== null && native.listening ? `Address: ${nativeAddress(native.machine)}` : native.tailscale === "ready" ? "Address: the device ports are closed" : `Address: ${TAILSCALE_MISSING_LINE}`);
    if (native.funnel) io.out("Tailscale Funnel exposes the device ports, so they stay closed. Turn Funnel off for ports 443 and 8443.");
    const settings = (await engine.call("settings.get")) as { hasKey: boolean };
    io.out(`OpenRouter key: ${settings.hasKey ? "saved" : "missing (run unframed setup)"}`);
    const providers = (await engine.call("providers.getStatuses", { refresh: true })) as { claude: { name: string; status: string }; codex: { name: string; status: string } };
    io.out(providerLine(providers.claude));
    io.out(providerLine(providers.codex));
    const { devices: list } = (await engine.call("native.devices")) as { devices: unknown[] };
    io.out(`Paired devices: ${list.length}`);
    const latest = await io.latestVersion().catch(() => undefined);
    if (latest !== undefined && latest !== io.version) io.out(`A newer version is out: ${latest}. Update with: unframed update`);
  });

export const setup = (dataDir: string, io: CliIo) =>
  withEngine(dataDir, async (engine) => {
    const settings = (await engine.call("settings.get")) as { hasKey: boolean };
    const answer = (await io.ask(settings.hasKey ? "OpenRouter key (Enter keeps the saved one): " : "OpenRouter key (sk-or-…, Enter to skip): ")).trim();
    if (answer !== "") {
      await engine.call("settings.update", { key: answer });
      io.out("Key saved.");
    }
    const providers = (await engine.call("providers.getStatuses", { refresh: true })) as { claude: { name: string; status: string }; codex: { name: string; status: string } };
    io.out(providerLine(providers.claude));
    io.out(providerLine(providers.codex));
    const native = (await engine.call("native.status")) as { tailscale: string; listening: boolean };
    const serve = await io.run("tailscale", ["serve", "status"]);
    if (native.tailscale !== "ready") io.out(TAILSCALE_MISSING_LINE);
    else if (!serve.ok && /access denied|permission|operator/i.test(`${serve.stderr}${serve.stdout}`)) {
      io.out("Unframed needs permission to run tailscale serve. Run this once:");
      io.out(`  ${OPERATOR_COMMAND}`);
    } else io.out(native.listening ? "Tailscale: ready." : "Tailscale: ready, but the device ports are closed. Check unframed status.");
  });
