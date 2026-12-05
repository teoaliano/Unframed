import net from "node:net";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import type { Instance } from "@unframed/contracts";
import { describe, expect, it } from "vitest";
import { makeRepo, repoEngineEnv } from "./gitRepos.ts";
import { startEngine, type TestEngine } from "./harness.ts";
import type { TestRpcClient } from "./rpcClient.ts";

const freePort = (): Promise<number> =>
  new Promise((resolve) => {
    const server = net.createServer();
    server.listen(0, "127.0.0.1", () => {
      const address = server.address() as net.AddressInfo;
      server.close(() => resolve(address.port));
    });
  });

const eventually = async <T>(read: () => Promise<T>, accept: (value: T) => boolean, timeoutMs = 30_000): Promise<T> => {
  const started = Date.now();
  for (;;) {
    const value = await read();
    if (accept(value)) return value;
    if (Date.now() - started > timeoutMs) throw new Error(`Timed out; last value: ${JSON.stringify(value)}`);
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
};

const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

const stateOf = async (rpc: TestRpcClient, project: string, id: string) => (await rpc.call("instances.status", { project, id })).state;

const becomes = (rpc: TestRpcClient, project: string, id: string, state: Instance["state"]) =>
  eventually(
    () => rpc.call("instances.status", { project, id }),
    (instance) => instance.state === state,
  );

const saveSetup = (engine: TestEngine, project: string, portMode: Record<string, unknown> = { mode: "free" }, setupCommand = "") => {
  const db = new DatabaseSync(join(engine.dataDir, "output", project, "unframed.sqlite"));
  try {
    const setup = { setupCommand, runCommand: "npm run dev", packageManager: "npm", portMode, files: [], mocks: [], warnings: [] };
    db.prepare("UPDATE repository SET setup = ? WHERE id = 1").run(JSON.stringify(setup));
  } finally {
    db.close();
  }
};

const instancesOf = async (count: number, env: Record<string, string> = {}, dataDir?: string) => {
  const root = await makeRepo();
  const engine = await startEngine({ env: await repoEngineEnv(env), ...(dataDir === undefined ? {} : { dataDir }) });
  const rpc = await engine.rpc();
  const added = await rpc.call("repositories.add", { path: root });
  const project = added.name;
  const ids = [added.instance.id];
  await becomes(rpc, project, ids[0]!, "stopped");
  for (let made = 1; made < count; made++) {
    const id = (await rpc.call("instances.create", { project })).id;
    await becomes(rpc, project, id, "stopped");
    ids.push(id);
  }
  return { root, engine, rpc, project, ids };
};

const demandedNow = async (rpc: TestRpcClient, project: string) => (await rpc.call("instances.demand", { project, client: "probe", ids: [] })).instances.map((instance) => instance.id);

describe("starting an Instance on intent, before anyone asks for it", () => {
  it("runs the dev server without demanding it, so the idle rule stops it when nobody clicks", async () => {
    const { engine, rpc, project, ids } = await instancesOf(1, { UNFRAMED_TEST_INSTANCE_IDLE_MS: "1500", UNFRAMED_TEST_INSTANCE_SAMPLE_MS: "200" });
    const [a] = ids as [string];
    saveSetup(engine, project);
    expect(await rpc.call("instances.prestart", { project, id: a })).toEqual({ instance: a });
    await becomes(rpc, project, a, "live");
    expect(await demandedNow(rpc, project)).toEqual([]);
    const stopped = await becomes(rpc, project, a, "stopped");
    expect(stopped.log).toContain("Unframed stopped this branch's dev server after it sat unused with no file changes.");
  });

  it("refuses an Instance whose Setup is missing or whose install never finished, and leaves it untouched", async () => {
    const { engine, rpc, project, ids } = await instancesOf(1);
    const [a] = ids as [string];
    expect(await rpc.call("instances.prestart", { project, id: a })).toEqual({ instance: null });
    saveSetup(engine, project, { mode: "free" }, "npm install");
    const db = new DatabaseSync(join(engine.dataDir, "output", project, "unframed.sqlite"));
    db.prepare("UPDATE instances SET installed = 0 WHERE id = ?").run(a);
    db.close();
    await engine.stop();
    const again = await startEngine({ dataDir: engine.dataDir, env: await repoEngineEnv() });
    const rpcAgain = await again.rpc();
    expect(await rpcAgain.call("instances.prestart", { project, id: a })).toEqual({ instance: null });
    await pause(500);
    expect(await rpcAgain.call("instances.status", { project, id: a })).toMatchObject({ state: "stopped", error: null });
  });

  it("lets a click reuse a start already under way instead of starting the server twice", async () => {
    const { engine, rpc, project, ids } = await instancesOf(1, { FAKE_DEV_LISTEN_DELAY_MS: "1500" });
    const [a] = ids as [string];
    saveSetup(engine, project);
    await rpc.call("instances.prestart", { project, id: a });
    await becomes(rpc, project, a, "starting");
    await rpc.call("instances.demand", { project, client: "window-1", ids: [a] });
    await becomes(rpc, project, a, "live");
    await pause(300);
    const live = await rpc.call("instances.status", { project, id: a });
    expect(live.state).toBe("live");
    expect(live.log.match(/^\$ npm run dev/gm)).toHaveLength(1);
    expect(await demandedNow(rpc, project)).toEqual([a]);
  });

  it("runs one speculative start at a time, and a newer intent replaces one still waiting", async () => {
    const { engine, rpc, project, ids } = await instancesOf(3, { FAKE_DEV_LISTEN_DELAY_MS: "1500" });
    const [a, b, c] = ids as [string, string, string];
    saveSetup(engine, project);
    await rpc.call("instances.prestart", { project, id: a });
    await rpc.call("instances.prestart", { project, id: b });
    await rpc.call("instances.prestart", { project, id: c });
    await becomes(rpc, project, a, "starting");
    expect(await stateOf(rpc, project, c)).toBe("stopped");
    await becomes(rpc, project, a, "live");
    await becomes(rpc, project, c, "live");
    expect(await stateOf(rpc, project, b)).toBe("stopped");
  });

  it("never starts when the running servers leave no room in the memory budget", async () => {
    const { engine, rpc, project, ids } = await instancesOf(2, { UNFRAMED_TEST_INSTANCE_BUDGET_BYTES: "1", UNFRAMED_TEST_INSTANCE_SAMPLE_MS: "200" });
    const [a, b] = ids as [string, string];
    saveSetup(engine, project);
    await rpc.call("instances.demand", { project, client: "window-1", ids: [a] });
    await becomes(rpc, project, a, "live");
    await pause(600);
    expect(await rpc.call("instances.prestart", { project, id: b })).toEqual({ instance: null });
    await pause(500);
    expect(await stateOf(rpc, project, a)).toBe("live");
    expect(await stateOf(rpc, project, b)).toBe("stopped");
  });

  it("on a single-port Repository, never stops a running or wanted Instance, and gives way to a click on another", async () => {
    const fixed = await freePort();
    const { engine, rpc, project, ids } = await instancesOf(2, { FAKE_DEV_LISTEN_DELAY_MS: "1000" });
    const [a, b] = ids as [string, string];
    saveSetup(engine, project, { mode: "single", port: fixed });
    await rpc.call("instances.demand", { project, client: "window-1", ids: [a] });
    await becomes(rpc, project, a, "live");
    expect(await rpc.call("instances.prestart", { project, id: b })).toEqual({ instance: null });
    await rpc.call("instances.demand", { project, client: "window-1", ids: [] });
    expect(await rpc.call("instances.prestart", { project, id: b })).toEqual({ instance: null });
    await pause(500);
    expect(await stateOf(rpc, project, a)).toBe("live");
    expect(await stateOf(rpc, project, b)).toBe("stopped");

    await rpc.call("instances.stop", { project, id: a });
    expect(await rpc.call("instances.prestart", { project, id: b })).toEqual({ instance: b });
    await becomes(rpc, project, b, "starting");
    await rpc.call("instances.demand", { project, client: "window-1", ids: [a] });
    expect(await becomes(rpc, project, a, "live")).toMatchObject({ upstreamPort: fixed });
    expect(await stateOf(rpc, project, b)).toBe("stopped");
  });

  it("when a project opens, starts only its most recently used Instance, remembered across restarts, and nothing when none was used", async () => {
    const { engine, rpc, project, ids } = await instancesOf(2);
    const [a, b] = ids as [string, string];
    saveSetup(engine, project);
    expect(await rpc.call("instances.prestart", { project })).toEqual({ instance: null });
    await rpc.call("instances.demand", { project, client: "window-1", ids: [a] });
    await becomes(rpc, project, a, "live");
    await rpc.call("instances.demand", { project, client: "window-1", ids: [b] });
    await becomes(rpc, project, b, "live");
    await rpc.call("instances.demand", { project, client: "window-1", ids: [] });
    await pause(300);
    await engine.stop();

    const again = await startEngine({ dataDir: engine.dataDir, env: await repoEngineEnv() });
    const rpcAgain = await again.rpc();
    expect(await rpcAgain.call("instances.prestart", { project })).toEqual({ instance: b });
    await becomes(rpcAgain, project, b, "live");
    await pause(500);
    expect(await stateOf(rpcAgain, project, a)).toBe("stopped");
    expect(await demandedNow(rpcAgain, project)).toEqual([]);
  });
});
