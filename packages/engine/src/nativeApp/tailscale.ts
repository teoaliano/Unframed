import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { funnelExposes, readTailscaleStatus, type TailscaleReading } from "@unframed/domain";

const MAC_APP_CLI = "/Applications/Tailscale.app/Contents/MacOS/Tailscale";

export const tailscaleCommand = (configured: string | undefined, platform: NodeJS.Platform): string => {
  if (configured !== undefined) return configured;
  if (platform === "darwin" && existsSync(MAC_APP_CLI)) return MAC_APP_CLI;
  return "tailscale";
};

const run = (command: string, args: ReadonlyArray<string>): Promise<{ ok: true; stdout: string } | { ok: false; missing: boolean; stderr: string }> =>
  new Promise((resolve) => {
    execFile(command, [...args], { timeout: 10_000, maxBuffer: 4 * 1024 * 1024 }, (error, stdout, stderr) => {
      if (error === null) return resolve({ ok: true, stdout });
      const code = (error as NodeJS.ErrnoException).code;
      resolve({ ok: false, missing: code === "ENOENT" || code === "EACCES", stderr: String(stderr || error.message) });
    });
  });

export interface Tailscale {
  readonly status: () => Promise<TailscaleReading>;
  readonly serve: (httpsPort: number, localPort: number) => Promise<{ ok: true } | { ok: false; error: string }>;
  readonly unserve: (httpsPort: number) => Promise<void>;
  readonly funnelOn: (name: string, httpsPorts: ReadonlyArray<number>) => Promise<boolean>;
}

export const makeTailscale = (command: string): Tailscale => ({
  status: async () => {
    const answer = await run(command, ["status", "--json"]);
    if (answer.ok) return readTailscaleStatus(answer.stdout);
    if (answer.missing) return { state: "missing" };
    return answer.stderr.toLowerCase().includes("logged out") || answer.stderr.toLowerCase().includes("needslogin")
      ? { state: "signed_out" }
      : { state: "missing" };
  },
  serve: async (httpsPort, localPort) => {
    const answer = await run(command, ["serve", "--bg", `--https=${httpsPort}`, `http://127.0.0.1:${localPort}`]);
    return answer.ok ? { ok: true } : { ok: false, error: answer.stderr.trim() };
  },
  unserve: async (httpsPort) => {
    await run(command, ["serve", `--https=${httpsPort}`, "off"]);
  },
  funnelOn: async (name, httpsPorts) => {
    const answer = await run(command, ["serve", "status", "--json"]);
    return answer.ok && funnelExposes(answer.stdout, name, httpsPorts);
  },
});
