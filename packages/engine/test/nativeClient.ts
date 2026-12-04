import { chmod, readFile, writeFile } from "node:fs/promises";
import http from "node:http";
import { join } from "node:path";
import WebSocket from "ws";
import { makeTempDir, startEngine, type RawResponse, type TestEngine } from "./engineProcess.ts";
import { connectRpc, type TestRpcClient } from "./rpcClient.ts";

export const MACHINE = "studio.tail1234.ts.net";
export const APP_ORIGIN = "unframed://app.unframed.design";

export interface FakeTailscaleState {
  readonly backend?: "Running" | "NeedsLogin" | "Stopped";
  readonly name?: string;
  readonly funnel?: ReadonlyArray<string>;
  readonly serveFails?: boolean;
}

const FAKE = `#!/usr/bin/env node
const fs = require("node:fs");
const dir = ${"__DIR__"};
const args = process.argv.slice(2);
fs.appendFileSync(dir + "/log.jsonl", JSON.stringify(args) + "\\n");
const state = JSON.parse(fs.readFileSync(dir + "/state.json", "utf8"));
if (args[0] === "status") {
  process.stdout.write(JSON.stringify({ BackendState: state.backend ?? "Running", Self: { DNSName: (state.name ?? "") + "." } }));
  process.exit(0);
}
if (args[0] === "serve" && args[1] === "status") {
  const allow = {};
  for (const hostPort of state.funnel ?? []) allow[hostPort] = true;
  process.stdout.write(JSON.stringify({ AllowFunnel: allow }));
  process.exit(0);
}
if (args[0] === "serve") {
  if (state.serveFails) { process.stderr.write("Access denied: serve config denied\\n"); process.exit(1); }
  process.exit(0);
}
process.exit(1);
`;

export interface FakeTailscale {
  readonly path: string;
  readonly set: (state: FakeTailscaleState) => Promise<void>;
  readonly calls: () => Promise<string[][]>;
}

export const fakeTailscale = async (state: FakeTailscaleState = {}): Promise<FakeTailscale> => {
  const dir = await makeTempDir("unframed-tailscale-");
  const path = join(dir, "tailscale");
  await writeFile(path, FAKE.replace("__DIR__", JSON.stringify(dir)));
  await chmod(path, 0o755);
  const set = (next: FakeTailscaleState) => writeFile(join(dir, "state.json"), JSON.stringify({ name: MACHINE, ...next }));
  await set(state);
  return {
    path,
    set,
    calls: async () =>
      (await readFile(join(dir, "log.jsonl"), "utf8").catch(() => ""))
        .split("\n")
        .filter((line) => line !== "")
        .map((line) => JSON.parse(line) as string[]),
  };
};

export interface NativeEngineOptions {
  readonly access?: boolean;
  readonly features?: string;
  readonly tailscale?: FakeTailscale;
  readonly dataDir?: string;
  readonly env?: Record<string, string | undefined>;
}

export const startNativeEngine = async (options: NativeEngineOptions = {}): Promise<{ engine: TestEngine; tailscale: FakeTailscale }> => {
  const tailscale = options.tailscale ?? (await fakeTailscale());
  const engine = await startEngine({
    ...(options.dataDir === undefined ? {} : { dataDir: options.dataDir }),
    dotenv: options.access === false ? "" : "NATIVE_ACCESS=on\n",
    env: {
      UNFRAMED_TAILSCALE: tailscale.path,
      UNFRAMED_TEST_NATIVE_CHECK_MS: "300",
      ...(options.features === undefined ? {} : { UNFRAMED_FEATURES: options.features }),
      ...options.env,
    },
  });
  return { engine, tailscale };
};

export const appPortOf = async (engine: TestEngine): Promise<number> => {
  const status = await (await engine.rpc()).call("native.status");
  if (!status.listening || status.appPort === null) throw new Error(`the device listener is not up: ${JSON.stringify(status)}`);
  return status.appPort;
};

export interface NativeRequestOptions {
  readonly method?: string;
  readonly key?: string;
  readonly host?: string;
  readonly origin?: string;
  readonly body?: unknown;
  readonly headers?: Record<string, string>;
}

export const nativeRequest = (port: number, path: string, options: NativeRequestOptions = {}): Promise<RawResponse> =>
  new Promise((resolve, reject) => {
    const headers: Record<string, string> = { host: options.host ?? MACHINE, ...options.headers };
    if (options.key !== undefined) headers["x-unframed-key"] = options.key;
    if (options.origin !== undefined) headers.origin = options.origin;
    const body = options.body === undefined ? undefined : JSON.stringify(options.body);
    if (body !== undefined) headers["content-type"] = "application/json";
    const req = http.request({ host: "127.0.0.1", port, path, method: options.method ?? (body === undefined ? "GET" : "POST"), headers, setHost: false }, (res) => {
      const chunks: Buffer[] = [];
      res.on("data", (chunk: Buffer) => chunks.push(chunk));
      res.on("end", () => {
        const data = Buffer.concat(chunks);
        resolve({ status: res.statusCode ?? 0, headers: res.headers, body: data, text: data.toString("utf8"), json: () => JSON.parse(data.toString("utf8")) });
      });
      res.on("error", reject);
    });
    req.on("error", reject);
    if (body !== undefined) req.write(body);
    req.end();
  });

export const pairNative = async (engine: TestEngine, port: number, kind: "iphone" | "ipad" = "iphone", name = "Test phone"): Promise<{ key: string; deviceId: string }> => {
  const started = await (await engine.rpc()).call("native.pairStart");
  const answer = await nativeRequest(port, "/api/native/pair", { body: { code: started.code, name, kind } });
  if (answer.status !== 200) throw new Error(`pairing failed: ${answer.text}`);
  return answer.json();
};

export const nativeRpc = (port: number, key: string): Promise<TestRpcClient> =>
  connectRpc(`ws://127.0.0.1:${port}/ws`, { ca: "", servername: MACHINE, headers: { host: MACHINE, "x-unframed-key": key } });

export const pageSocket = (port: number, key: string, options: { origin?: string; host?: string } = {}): WebSocket => {
  const socket = new WebSocket(`ws://127.0.0.1:${port}/ws`, [`unframed-key.${key}`], {
    headers: { host: options.host ?? MACHINE, origin: options.origin ?? APP_ORIGIN },
  });
  socket.on("error", () => {});
  return socket;
};

export const socketOutcome = (socket: WebSocket): Promise<{ opened: boolean; status?: number; protocol?: string }> =>
  new Promise((resolve) => {
    socket.once("open", () => resolve({ opened: true, protocol: socket.protocol }));
    socket.once("unexpected-response", (_req, res) => resolve({ opened: false, status: res.statusCode ?? 0 }));
    socket.once("error", () => resolve({ opened: false }));
  });
