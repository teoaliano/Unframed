import { execFileSync, spawn } from "node:child_process";
import { constants, existsSync } from "node:fs";
import { copyFile, mkdir, mkdtemp, readFile, readdir, realpath, stat, writeFile } from "node:fs/promises";
import net from "node:net";
import { getPriority, tmpdir } from "node:os";
import { join, relative } from "node:path";
import { DatabaseSync } from "node:sqlite";
import type { Instance } from "@unframed/contracts";
import { describe, expect, it } from "vitest";
import { spawnTracked, stopTracked, sweepLeftovers } from "../src/instances/processes.ts";
import { isAlive } from "../src/lifeline.ts";
import { git, makeRepo, repoEngineEnv } from "./gitRepos.ts";
import { rawRequest, startEngine } from "./harness.ts";
import type { TestRpcClient } from "./rpcClient.ts";

const treeOf = async (root: string): Promise<Record<string, string>> => {
  const tree: Record<string, string> = {};
  const walk = async (dir: string) => {
    for (const entry of await readdir(dir, { withFileTypes: true })) {
      if (entry.name === ".git") continue;
      const path = join(dir, entry.name);
      const info = await stat(path);
      tree[relative(root, path)] = entry.isDirectory() ? "dir" : `${info.size}:${info.mtimeMs}`;
      if (entry.isDirectory()) await walk(path);
    }
  };
  await walk(root);
  return tree;
};

const answers = (port: number): Promise<boolean> =>
  new Promise((resolve) => {
    const socket = net.connect({ host: "127.0.0.1", port });
    socket.setTimeout(500);
    socket.once("connect", () => {
      socket.destroy();
      resolve(true);
    });
    socket.once("error", () => resolve(false));
    socket.once("timeout", () => {
      socket.destroy();
      resolve(false);
    });
  });

const freePort = (): Promise<number> =>
  new Promise((resolve) => {
    const server = net.createServer();
    server.listen(0, "127.0.0.1", () => {
      const address = server.address() as net.AddressInfo;
      server.close(() => resolve(address.port));
    });
  });

const eventually = async <T>(read: () => Promise<T>, accept: (value: T) => boolean, timeoutMs = 20_000): Promise<T> => {
  const started = Date.now();
  for (;;) {
    const value = await read();
    if (accept(value)) return value;
    if (Date.now() - started > timeoutMs) throw new Error(`Timed out; last value: ${JSON.stringify(value)}`);
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
};

const settled = (rpc: TestRpcClient, project: string, id: string) =>
  eventually(
    () => rpc.call("instances.status", { project, id }),
    (instance) => instance.state !== "creating" && instance.state !== "installing" && instance.state !== "starting",
  );

const addRepository = async (env: Record<string, string | undefined> = {}) => {
  const root = await makeRepo();
  await writeFile(join(root, ".env.local"), "SECRET=shh\n");
  const engine = await startEngine({ env: await repoEngineEnv(env) });
  const rpc = await engine.rpc();
  const added = await rpc.call("repositories.add", { path: root });
  const first = await settled(rpc, added.name, added.instance.id);
  return { root, engine, rpc, project: added.name, added, first };
};

const withDaemons = async (port: number, run: () => Promise<void>) => {
  const daemons = execFileSync("lsof", ["-nP", "-t", `-iTCP:${port}`, "-sTCP:LISTEN"], { encoding: "utf8" }).split(/\s+/).filter((pid) => /^\d+$/.test(pid)).map(Number);
  try {
    await run();
  } finally {
    for (const pid of daemons) {
      try {
        process.kill(pid, "SIGKILL");
      } catch {
        continue;
      }
    }
  }
};

const info = async (port: number) => JSON.parse((await rawRequest(port, "/__fake/info")).text) as { argv: string[]; envPort: string; cwd: string; pid: number };

describe("creating an Instance", () => {
  it("adds a Repository with its first Instance: a fresh worktree from the current branch, .env files copied, the exclude merged, the setup command run", async () => {
    const root = await makeRepo();
    await writeFile(join(root, ".env.local"), "SECRET=shh\n");
    await writeFile(join(root, "src", "pages", "index.html"), "<h1>Work in progress</h1>\n");
    const before = await treeOf(root);
    const engine = await startEngine({ env: await repoEngineEnv() });
    const rpc = await engine.rpc();
    const added = await rpc.call("repositories.add", { path: root });
    const id = added.instance.id;
    expect(id).toMatch(/^[0-9a-f]{8}$/);
    const worktree = join(engine.dataDir, "worktrees", "my-app", `unframed-${id}-${id}`);
    expect(added.uncommitted).toBe(true);
    expect(added.instance).toEqual({
      id,
      repository: "my-app",
      branch: `unframed/${id}`,
      baseRef: "trunk",
      worktree,
      state: "installing",
      proxyPort: null,
      upstreamPort: null,
      error: null,
      log: expect.any(String),
      changes: 0,
      recording: null,
    });

    const ready = await settled(rpc, "my-app", id);
    expect(ready.state).toBe("stopped");
    expect(await readFile(join(worktree, "installed.txt"), "utf8")).toBe("yes\n");
    expect(await readFile(join(worktree, ".env.local"), "utf8")).toBe("SECRET=shh\n");
    expect(await readFile(join(worktree, "src", "pages", "index.html"), "utf8")).toBe("<h1>Hello</h1>\n");
    expect((await readFile(join(root, ".git", "info", "exclude"), "utf8")).split("\n")).toContain("/.env.local");
    expect(git(worktree, "rev-parse", "--abbrev-ref", "HEAD").trim()).toBe(`unframed/${id}`);
    expect(await treeOf(root)).toEqual(before);
    expect((await rpc.call("instances.list", { project: "my-app" })).instances).toEqual([ready]);
  });

  it("creates an Instance on a named branch from a picked base, merging the exclude once", async () => {
    const { root, engine, rpc, project } = await addRepository();
    git(root, "checkout", "-q", "-b", "other");
    await writeFile(join(root, "other.txt"), "other\n");
    git(root, "add", ".");
    git(root, "commit", "-q", "-m", "other");
    git(root, "checkout", "-q", "trunk");

    const created = await rpc.call("instances.create", { project, base: "other", branch: "try/Red_Header" });
    expect(created).toMatchObject({ branch: "try/Red_Header", baseRef: "other", state: "installing" });
    expect(created.worktree).toBe(join(engine.dataDir, "worktrees", project, `try-red-header-${created.id}`));
    expect((await settled(rpc, project, created.id)).state).toBe("stopped");
    expect(await readFile(join(created.worktree, "other.txt"), "utf8")).toBe("other\n");
    expect((await readFile(join(root, ".git", "info", "exclude"), "utf8")).split("\n").filter((line) => line === "/.env.local")).toHaveLength(1);
    expect((await rpc.call("instances.list", { project })).instances.map((instance) => instance.branch)).toContain("try/Red_Header");
  });

  it("refuses a taken branch, a bad branch name, an unknown base and a project that is not a Repository", async () => {
    const { rpc, project, first } = await addRepository();
    await expect(rpc.call("instances.create", { project, branch: first.branch })).rejects.toMatchObject({
      code: "conflict",
      message: `A branch named "${first.branch}" already exists.`,
    });
    await expect(rpc.call("instances.create", { project, branch: "no..dots" })).rejects.toMatchObject({ code: "bad_request", message: '"no..dots" is not a valid branch name.' });
    await expect(rpc.call("instances.create", { project, base: "nowhere" })).rejects.toMatchObject({ code: "bad_request", message: 'There is no branch or commit named "nowhere".' });
    await rpc.call("projects.create", { name: "board" });
    await expect(rpc.call("instances.create", { project: "board" })).rejects.toMatchObject({ code: "bad_request", message: "That project is not a Repository." });
    await expect(rpc.call("instances.status", { project, id: "deadbeef" })).rejects.toMatchObject({ code: "not_found", message: "That worktree does not exist." });
    expect((await rpc.call("instances.list", { project })).instances).toHaveLength(1);
  });

  it("reports a setup command that fails", async () => {
    const root = await makeRepo();
    await writeFile(join(root, "install.js"), 'console.error("install broke"); process.exit(4);\n');
    git(root, "commit", "-q", "-am", "break install");
    const engine = await startEngine({ env: await repoEngineEnv() });
    const rpc = await engine.rpc();
    const added = await rpc.call("repositories.add", { path: root });
    const failed = await settled(rpc, added.name, added.instance.id);
    expect(failed.state).toBe("failed");
    expect(failed.error).toMatch(/^The setup command failed/);
    expect(failed.log).toContain("install broke");
  });
});

describe("removing an Instance", () => {
  it("deletes the worktree and keeps the branch, or deletes both", async () => {
    const { root, rpc, project, first } = await addRepository();
    const removed = await rpc.call("instances.remove", { project, id: first.id });
    expect(removed).toMatchObject({ id: first.id, state: "removed" });
    expect(existsSync(first.worktree)).toBe(false);
    expect(git(root, "branch", "--list", first.branch).trim()).not.toBe("");
    expect(await rpc.call("instances.status", { project, id: first.id })).toMatchObject({ state: "removed" });

    const second = await settled(rpc, project, (await rpc.call("instances.create", { project })).id);
    await rpc.call("instances.remove", { project, id: second.id, deleteBranch: true });
    expect(existsSync(second.worktree)).toBe(false);
    expect(git(root, "branch", "--list", second.branch).trim()).toBe("");
    await expect(rpc.call("instances.start", { project, id: second.id })).rejects.toMatchObject({ code: "conflict", message: "That branch's worktree was removed." });
  });

  it("refuses unpushed and unmerged commits, and uncommitted changes, unless forced", async () => {
    const { root, rpc, project, first } = await addRepository();
    await writeFile(join(first.worktree, "draft.txt"), "draft\n");
    await expect(rpc.call("instances.remove", { project, id: first.id })).rejects.toMatchObject({
      code: "conflict",
      message: `The worktree of "${first.branch}" has uncommitted changes. Remove it anyway to lose them.`,
    });
    git(first.worktree, "add", ".");
    git(first.worktree, "commit", "-q", "-m", "draft");
    await expect(rpc.call("instances.remove", { project, id: first.id, deleteBranch: true })).rejects.toMatchObject({
      code: "conflict",
      message: `The branch "${first.branch}" has work that is not pushed or merged. Remove it anyway to lose that work.`,
    });
    expect(existsSync(first.worktree)).toBe(true);

    git(root, "merge", "-q", "--ff-only", first.branch);
    await rpc.call("instances.remove", { project, id: first.id, deleteBranch: true });
    expect(existsSync(first.worktree)).toBe(false);

    const second = await settled(rpc, project, (await rpc.call("instances.create", { project })).id);
    await writeFile(join(second.worktree, "draft.txt"), "lost\n");
    git(second.worktree, "add", ".");
    git(second.worktree, "commit", "-q", "-m", "lost");
    await rpc.call("instances.remove", { project, id: second.id, force: true, deleteBranch: true });
    expect(existsSync(second.worktree)).toBe(false);
    expect(git(root, "branch", "--list", second.branch).trim()).toBe("");
  });

  it("refuses unpushed commits when git warns that the base name is ambiguous", async () => {
    const { root, rpc, project, first } = await addRepository();
    git(root, "tag", first.baseRef);
    await writeFile(join(first.worktree, "draft.txt"), "draft\n");
    git(first.worktree, "add", ".");
    git(first.worktree, "commit", "-q", "-m", "draft");
    await expect(rpc.call("instances.remove", { project, id: first.id, deleteBranch: true })).rejects.toMatchObject({
      code: "conflict",
      message: `The branch "${first.branch}" has work that is not pushed or merged. Remove it anyway to lose that work.`,
    });
    expect(git(root, "branch", "--list", first.branch).trim()).not.toBe("");
  });
});

describe("running an Instance", () => {
  it("starts on a free port with PORT and the port flag, verifies the bound port, and stops", async () => {
    const { rpc, project, first } = await addRepository();
    const states = rpc.subscribe("instances.subscribe", { project });
    const live = await rpc.call("instances.start", { project, id: first.id });
    expect(live).toMatchObject({ id: first.id, state: "live", error: null });
    const port = live.upstreamPort!;
    expect(port).toBeGreaterThan(0);
    expect(live.log).toContain(`http://localhost:${port}/`);
    const started = await info(port);
    expect(started.argv).toEqual(["--port", String(port)]);
    expect(started.envPort).toBe(String(port));
    expect(started.cwd).toBe(await realpath(first.worktree));
    expect(await rpc.call("instances.status", { project, id: first.id })).toMatchObject({ state: "live", upstreamPort: port });

    const stopped = await rpc.call("instances.stop", { project, id: first.id });
    expect(stopped).toMatchObject({ state: "stopped", upstreamPort: null });
    expect(await answers(port)).toBe(false);
    await eventually(
      async () => states.values.map((instance: Instance) => instance.state),
      (seen) => seen.includes("starting") && seen.includes("live") && seen.at(-1) === "stopped",
    );
    await states.close();
  });

  it("runs two Instances at once on different ports", async () => {
    const { rpc, project, first } = await addRepository();
    const second = await settled(rpc, project, (await rpc.call("instances.create", { project })).id);
    const [a, b] = await Promise.all([rpc.call("instances.start", { project, id: first.id }), rpc.call("instances.start", { project, id: second.id })]);
    expect(a.upstreamPort).not.toBe(b.upstreamPort);
    expect((await info(a.upstreamPort!)).cwd).toBe(await realpath(first.worktree));
    expect((await info(b.upstreamPort!)).cwd).toBe(await realpath(second.worktree));
  });

  it("reports a server that exits before it listens, with its log", async () => {
    const { rpc, project, first } = await addRepository({ FAKE_DEV_EXIT_CODE: "3" });
    const failed = await rpc.call("instances.start", { project, id: first.id });
    expect(failed.state).toBe("failed");
    expect(failed.error).toMatch(/^The dev server exited with code 3 before it listened on port \d+\.$/);
    expect(failed.log).toContain("fake dev server: giving up");
  });

  it("reports a server that listens on another port than the one it was given", async () => {
    const pinned = await freePort();
    const { rpc, project, first } = await addRepository({ FAKE_DEV_LISTEN_PORT: String(pinned), UNFRAMED_TEST_INSTANCE_MOVED_SETTLE_MS: "500" });
    const failed = await rpc.call("instances.start", { project, id: first.id });
    expect(failed.state).toBe("failed");
    expect(failed.error).toMatch(
      new RegExp(`^The dev server listened on port ${pinned}, never on port \\d+, the port Unframed gave it\\. Make its run command listen on \\$PORT or the --port flag\\.$`),
    );
    expect(await answers(pinned)).toBe(false);
  });

  it("does not take another program answering on the port it gave the dev server for that server, and reports the port the server listened on", async () => {
    const signals = await mkdtemp(join(tmpdir(), "unframed-port-"));
    const reported = join(signals, "given");
    const go = join(signals, "go");
    const { rpc, project, first } = await addRepository({ FAKE_DEV_LISTEN_PORT: "0", FAKE_DEV_REPORT_PORT: reported, FAKE_DEV_AWAIT: go, UNFRAMED_TEST_INSTANCE_MOVED_SETTLE_MS: "500" });
    const starting = rpc.call("instances.start", { project, id: first.id });
    const given = Number(await eventually(() => readFile(reported, "utf8").catch(() => ""), (text) => text !== ""));
    const squatter = net.createServer((socket) => socket.end());
    await new Promise<void>((resolve) => squatter.listen(given, "127.0.0.1", resolve));
    try {
      await eventually(() => answers(given), Boolean);
      await new Promise((resolve) => setTimeout(resolve, 1_000));
      await writeFile(go, "");
      const failed = await starting;
      expect(failed.state).toBe("failed");
      expect(failed.error).toMatch(new RegExp(`^The dev server listened on port \\d+, never on port ${given}, the port Unframed gave it\\.`));
    } finally {
      await new Promise((resolve) => squatter.close(resolve));
    }
  });

  it("names the program holding the port it gave the dev server when the server never answers there itself", async () => {
    const signals = await mkdtemp(join(tmpdir(), "unframed-port-"));
    const reported = join(signals, "given");
    const { rpc, project, first } = await addRepository({ FAKE_DEV_REPORT_PORT: reported, FAKE_DEV_AWAIT: join(signals, "never"), UNFRAMED_TEST_INSTANCE_START_TIMEOUT_MS: "3000" });
    const starting = rpc.call("instances.start", { project, id: first.id });
    const given = Number(await eventually(() => readFile(reported, "utf8").catch(() => ""), (text) => text !== ""));
    const squatter = net.createServer((socket) => socket.end());
    await new Promise<void>((resolve) => squatter.listen(given, "127.0.0.1", resolve));
    try {
      const failed = await starting;
      expect(failed.state).toBe("failed");
      expect(failed.error).toBe(`The dev server did not listen on port ${given} within 3 seconds. node, a program its run command did not start, answers on that port. Stop it, then start the dev server again.`);
    } finally {
      await new Promise((resolve) => squatter.close(resolve));
    }
  });

  it("goes live on a dev server its run command launched as a daemon, outside the command's own processes", async () => {
    const { rpc, project, first } = await addRepository({ FAKE_DEV_DAEMON: "launch", UNFRAMED_TEST_INSTANCE_START_TIMEOUT_MS: "20000" });
    const live = await rpc.call("instances.start", { project, id: first.id });
    expect(live).toMatchObject({ state: "live", error: null });
    expect(await info(live.upstreamPort!)).toMatchObject({ envPort: String(live.upstreamPort) });
    await rpc.call("instances.stop", { project, id: first.id });
    await eventually(() => answers(live.upstreamPort!), (answering) => !answering);
  });

  it.skipIf(process.platform === "win32")("stops a daemon its run command launched in a process group of its own, so the next start gets the port", async () => {
    const { rpc, project, first } = await addRepository({ FAKE_DEV_DAEMON: "launch", FAKE_DEV_ORPHAN: "1", UNFRAMED_TEST_INSTANCE_START_TIMEOUT_MS: "20000" });
    const live = await rpc.call("instances.start", { project, id: first.id });
    expect(live).toMatchObject({ state: "live", error: null });
    await withDaemons(live.upstreamPort!, async () => {
      await rpc.call("instances.stop", { project, id: first.id });
      await eventually(() => answers(live.upstreamPort!), (answering) => !answering);
    });
  });

  it.skipIf(process.platform === "win32")("stops a daemon its run command launched in a process group of its own when the run command exits by itself", async () => {
    const signals = await mkdtemp(join(tmpdir(), "unframed-launcher-"));
    const launcher = join(signals, "pid");
    const { rpc, project, first } = await addRepository({ FAKE_DEV_DAEMON: "launch", FAKE_DEV_ORPHAN: "1", FAKE_DEV_LAUNCHER_PID: launcher, UNFRAMED_TEST_INSTANCE_START_TIMEOUT_MS: "20000" });
    const live = await rpc.call("instances.start", { project, id: first.id });
    expect(live).toMatchObject({ state: "live", error: null });
    await withDaemons(live.upstreamPort!, async () => {
      process.kill(Number(await readFile(launcher, "utf8")), "SIGTERM");
      await eventually(() => rpc.call("instances.status", { project, id: first.id }), (instance) => instance.state === "failed");
      await eventually(() => answers(live.upstreamPort!), (answering) => !answering, 10_000);
    });
  });

  it.skipIf(process.platform === "win32")("stops a daemon its run command launched in a process group of its own when the next engine starts after a crash", async () => {
    const { engine, rpc, project, first } = await addRepository({ FAKE_DEV_DAEMON: "launch", FAKE_DEV_ORPHAN: "1", UNFRAMED_TEST_INSTANCE_START_TIMEOUT_MS: "20000" });
    const live = await rpc.call("instances.start", { project, id: first.id });
    expect(live).toMatchObject({ state: "live", error: null });
    await withDaemons(live.upstreamPort!, async () => {
      await engine.stop("SIGKILL");
      await new Promise((resolve) => setTimeout(resolve, 500));
      expect(await answers(live.upstreamPort!)).toBe(true);
      const next = await startEngine({ dataDir: engine.dataDir, env: await repoEngineEnv() });
      await next.rpc();
      await eventually(() => answers(live.upstreamPort!), (answering) => !answering, 10_000);
    });
  });

  it.skipIf(process.platform === "win32")("leaves running a server its run command did not start when the Instance stops, even one that started after the command on the same port", async () => {
    const signals = await mkdtemp(join(tmpdir(), "unframed-bystander-"));
    const reported = join(signals, "given");
    const { rpc, project, first } = await addRepository({ FAKE_DEV_REPORT_PORT: reported, FAKE_DEV_LISTEN_DELAY_MS: "1500", UNFRAMED_TEST_INSTANCE_START_TIMEOUT_MS: "20000" });
    const starting = rpc.call("instances.start", { project, id: first.id });
    const given = Number(await eventually(() => readFile(reported, "utf8").catch(() => ""), (text) => text !== ""));
    const bystander = spawn(process.execPath, ["-e", `require("node:http").createServer((req, res) => res.end("bystander")).listen(${given}, "::1")`], { detached: true, stdio: "ignore" });
    try {
      const live = await starting;
      expect(live).toMatchObject({ state: "live", upstreamPort: given });
      expect(execFileSync("lsof", ["-nP", "-t", `-iTCP:${given}`, "-sTCP:LISTEN"], { encoding: "utf8" }).split(/\s+/)).toContain(String(bystander.pid));
      await rpc.call("instances.stop", { project, id: first.id });
      await new Promise((resolve) => setTimeout(resolve, 1_000));
      expect(isAlive(bystander.pid!)).toBe(true);
    } finally {
      bystander.kill("SIGKILL");
    }
  });

  it.skipIf(process.platform === "win32")("leaves running a daemon its run command launched while the Instance is still starting, and stops it at the next start once it listens on the port that run had", async () => {
    const signals = await mkdtemp(join(tmpdir(), "unframed-starting-"));
    const served = join(signals, "pid");
    const reported = join(signals, "given");
    const release = join(signals, "release");
    const { rpc, project, first } = await addRepository({ FAKE_DEV_DAEMON: "launch", FAKE_DEV_ORPHAN: "1", FAKE_DEV_SERVED_PID: served, FAKE_DEV_REPORT_PORT: reported, FAKE_DEV_AWAIT: release, UNFRAMED_TEST_INSTANCE_START_TIMEOUT_MS: "20000" });
    const starting = rpc.call("instances.start", { project, id: first.id });
    const daemon = Number(await eventually(() => readFile(served, "utf8").catch(() => ""), (text) => text !== ""));
    try {
      const given = Number(await readFile(reported, "utf8"));
      expect((await rpc.call("instances.status", { project, id: first.id })).state).toBe("starting");
      expect((await rpc.call("instances.stop", { project, id: first.id })).state).toBe("stopped");
      await starting;
      expect(isAlive(daemon)).toBe(true);
      await writeFile(release, "");
      await eventually(() => answers(given), Boolean);
      const live = await rpc.call("instances.start", { project, id: first.id });
      expect(live).toMatchObject({ state: "live", error: null });
      expect(goneOrZombie(daemon)).toBe(true);
      expect((await info(live.upstreamPort!)).pid).not.toBe(daemon);
      await rpc.call("instances.stop", { project, id: first.id });
    } finally {
      if (isAlive(daemon)) process.kill(daemon, "SIGKILL");
    }
  });

  const stoppedWhileStarting = async () => {
    const signals = await mkdtemp(join(tmpdir(), "unframed-late-"));
    const served = join(signals, "pid");
    const reported = join(signals, "given");
    const release = join(signals, "release");
    const repository = await addRepository({ FAKE_DEV_DAEMON: "launch", FAKE_DEV_ORPHAN: "1", FAKE_DEV_SERVED_PID: served, FAKE_DEV_REPORT_PORT: reported, FAKE_DEV_AWAIT: release, UNFRAMED_TEST_INSTANCE_START_TIMEOUT_MS: "20000" });
    const { rpc, project, first } = repository;
    const starting = rpc.call("instances.start", { project, id: first.id });
    const daemon = Number(await eventually(() => readFile(served, "utf8").catch(() => ""), (text) => text !== ""));
    const given = Number(await readFile(reported, "utf8"));
    expect((await rpc.call("instances.stop", { project, id: first.id })).state).toBe("stopped");
    await starting;
    expect(isAlive(daemon)).toBe(true);
    const listen = async () => {
      await writeFile(release, "");
      await eventually(() => answers(given), Boolean);
    };
    return { ...repository, daemon, given, listen };
  };

  it.skipIf(process.platform === "win32")("stops a daemon a stopped run left on its port when the Instance is removed", async () => {
    const { rpc, project, first, daemon, listen } = await stoppedWhileStarting();
    try {
      await listen();
      expect((await rpc.call("instances.remove", { project, id: first.id, force: true })).state).toBe("removed");
      expect(goneOrZombie(daemon)).toBe(true);
    } finally {
      if (isAlive(daemon)) process.kill(daemon, "SIGKILL");
    }
  });

  it.skipIf(process.platform === "win32")("stops a daemon a removed Instance's stopped run starts on its port later, at the next start of another Instance of its Repository", async () => {
    const { rpc, project, first, daemon, given, listen } = await stoppedWhileStarting();
    try {
      const second = await settled(rpc, project, (await rpc.call("instances.create", { project })).id);
      await rpc.call("instances.remove", { project, id: first.id, force: true });
      expect(isAlive(daemon)).toBe(true);
      await listen();
      const live = await rpc.call("instances.start", { project, id: second.id });
      expect(live).toMatchObject({ state: "live", error: null });
      expect(goneOrZombie(daemon)).toBe(true);
      expect(await answers(given)).toBe(false);
      await rpc.call("instances.stop", { project, id: second.id });
    } finally {
      if (isAlive(daemon)) process.kill(daemon, "SIGKILL");
    }
  });

  it.skipIf(process.platform === "win32")("stops a daemon a stopped run starts on its port later when the next engine starts", async () => {
    const { engine, daemon, given, listen } = await stoppedWhileStarting();
    try {
      await engine.stop();
      await listen();
      const next = await startEngine({ dataDir: engine.dataDir, env: await repoEngineEnv() });
      await next.rpc();
      await eventually(() => answers(given), (answering) => !answering, 10_000);
      expect(goneOrZombie(daemon)).toBe(true);
    } finally {
      if (isAlive(daemon)) process.kill(daemon, "SIGKILL");
    }
  });

  it.skipIf(process.platform === "win32")("on a single-port Repository, stops a daemon another Instance's stopped run left on the fixed port before starting this one", async () => {
    const fixed = await freePort();
    const signals = await mkdtemp(join(tmpdir(), "unframed-stray-"));
    const served = join(signals, "pid");
    const release = join(signals, "release");
    const { engine, rpc, project, first } = await addRepository({ FAKE_DEV_DAEMON: "launch", FAKE_DEV_ORPHAN: "1", FAKE_DEV_SERVED_PID: served, FAKE_DEV_AWAIT: release, UNFRAMED_TEST_INSTANCE_START_TIMEOUT_MS: "20000" });
    const db = new DatabaseSync(join(engine.dataDir, "output", project, "unframed.sqlite"));
    try {
      const setup = { setupCommand: "", runCommand: "npm run dev", packageManager: "npm", portMode: { mode: "single", port: fixed }, files: [], mocks: [], warnings: [] };
      db.prepare("UPDATE repository SET setup = ? WHERE id = 1").run(JSON.stringify(setup));
    } finally {
      db.close();
    }
    const second = await settled(rpc, project, (await rpc.call("instances.create", { project })).id);
    const starting = rpc.call("instances.start", { project, id: first.id });
    const daemon = Number(await eventually(() => readFile(served, "utf8").catch(() => ""), (text) => text !== ""));
    try {
      expect((await rpc.call("instances.stop", { project, id: first.id })).state).toBe("stopped");
      await starting;
      await writeFile(release, "");
      await eventually(() => answers(fixed), Boolean);
      const live = await rpc.call("instances.start", { project, id: second.id });
      expect(live).toMatchObject({ state: "live", upstreamPort: fixed, error: null });
      expect(goneOrZombie(daemon)).toBe(true);
      expect((await info(fixed)).cwd).toBe(await realpath(second.worktree));
      await rpc.call("instances.stop", { project, id: second.id });
    } finally {
      if (isAlive(daemon)) process.kill(daemon, "SIGKILL");
    }
  });

  it.skipIf(process.platform === "win32")("names the program that started its app again after a stop, never stops that program or its other apps, and drops the name once a later stop sees no restart", async () => {
    const signals = await mkdtemp(join(tmpdir(), "unframed-supervisor-"));
    const supervisorBinary = join(signals, "supervisor");
    await copyFile(process.execPath, supervisorBinary, constants.COPYFILE_FICLONE);
    const otherPort = await freePort();
    const supervise = `const fs = require("node:fs"); const { spawn } = require("node:child_process");
require("node:http").createServer((req, res) => res.end("other app")).listen(${otherPort}, "127.0.0.1");
const request = ${JSON.stringify(join(signals, "request.json"))};
const run = (app) => spawn(app.node, app.argv, { cwd: app.cwd, env: app.env, stdio: "ignore" }).once("exit", () => setTimeout(() => run(app), 100));
const poll = () => { if (fs.existsSync(request)) { const app = JSON.parse(fs.readFileSync(request, "utf8")); fs.rmSync(request); run(app); } setTimeout(poll, 50); };
poll();`;
    const supervisor = spawn(supervisorBinary, ["-e", supervise], { detached: true, stdio: "ignore" });
    try {
      await eventually(() => answers(otherPort), (answering) => answering);
      const { rpc, project, first } = await addRepository({ FAKE_DEV_SUPERVISOR: signals, UNFRAMED_TEST_INSTANCE_START_TIMEOUT_MS: "20000" });
      const live = await rpc.call("instances.start", { project, id: first.id });
      expect(live).toMatchObject({ state: "live", error: null });
      const stopped = await rpc.call("instances.stop", { project, id: first.id });
      expect(stopped).toMatchObject({ state: "stopped", error: "Unframed stopped the dev server, but supervisor started node again, so it can still hold the port. Unframed never stops supervisor itself, since other programs may use it. Stop node from supervisor, then start the dev server again." });
      expect(stopped.log).toContain("started node again");
      expect(isAlive(supervisor.pid!)).toBe(true);
      expect(await answers(otherPort)).toBe(true);
      process.kill(-supervisor.pid!, "SIGKILL");
      await eventually(async () => isAlive(supervisor.pid!), (alive) => !alive);
      const starting = rpc.call("instances.start", { project, id: first.id });
      await eventually(() => readFile(join(signals, "request.json"), "utf8").catch(() => ""), (text) => text !== "");
      expect((await rpc.call("instances.stop", { project, id: first.id })).error).toBeNull();
      await starting;
    } finally {
      if (isAlive(supervisor.pid!)) process.kill(-supervisor.pid!, "SIGKILL");
    }
  });

  it.skipIf(process.platform === "win32")("goes live on a port a container runtime's forwarder answers for the run command, as a Compose setup publishes it", async () => {
    const signals = await mkdtemp(join(tmpdir(), "unframed-port-"));
    const reported = join(signals, "given");
    const forwarder = join(signals, "docker-proxy");
    await copyFile(process.execPath, forwarder, constants.COPYFILE_FICLONE);
    const publish = `const fs = require("node:fs"); const wait = () => { const port = Number(fs.existsSync(${JSON.stringify(reported)}) ? fs.readFileSync(${JSON.stringify(reported)}, "utf8") : 0); if (port > 0) require("node:http").createServer((req, res) => res.end("published")).listen(port, "127.0.0.1"); else setTimeout(wait, 50); }; wait();`;
    const runtime = spawn(forwarder, ["-e", publish], { stdio: "ignore" });
    try {
      await new Promise((resolve) => setTimeout(resolve, 1_500));
      const { rpc, project, first } = await addRepository({ FAKE_DEV_REPORT_PORT: reported, FAKE_DEV_AWAIT: join(signals, "never"), UNFRAMED_TEST_INSTANCE_START_TIMEOUT_MS: "20000" });
      const live = await rpc.call("instances.start", { project, id: first.id });
      expect(live).toMatchObject({ state: "live", error: null, upstreamPort: Number(await readFile(reported, "utf8")) });
    } finally {
      runtime.kill("SIGKILL");
    }
  });

  it("waits for its own port when the dev command prints and opens another server first, as an app with its backend on the next port does", async () => {
    const { rpc, project, first } = await addRepository({ FAKE_DEV_COMPANION: "1", FAKE_DEV_LISTEN_DELAY_MS: "2000" });
    const live = await rpc.call("instances.start", { project, id: first.id });
    expect(live).toMatchObject({ state: "live", error: null });
    const port = live.upstreamPort!;
    expect(live.log).toContain(`http://localhost:${port + 1}`);
    expect((await info(port)).argv).toEqual(["--port", String(port)]);
  });

  it("starts again on a new port when the dev server stops because a port it needs is taken, once", async () => {
    const { rpc, project, first } = await addRepository({ FAKE_DEV_TAKEN_TIMES: "1" });
    const live = await rpc.call("instances.start", { project, id: first.id });
    expect(live).toMatchObject({ state: "live", error: null });
    const tried = [...live.log.matchAll(/^\$ .*--port (\d+)$/gm)].map((match) => Number(match[1]));
    expect(tried).toHaveLength(2);
    expect(tried[1]).toBe(live.upstreamPort);
    expect(tried[0]).not.toBe(tried[1]);
    expect(live.log).toContain(`A port the dev server needs was taken, so Unframed starts it again on port ${tried[1]}.`);

    const second = await settled(rpc, project, (await rpc.call("instances.create", { project })).id);
    await writeFile(join(second.worktree, ".fake-taken"), "-5");
    const failed = await rpc.call("instances.start", { project, id: second.id });
    expect(failed.state).toBe("failed");
    expect(failed.error).toMatch(/^The dev server exited with code 1 before it listened on port \d+\.$/);
    expect([...failed.log.matchAll(/starts it again/g)]).toHaveLength(1);
  });

  it("kills every dev server when the engine quits", async () => {
    const { engine, rpc, project, first } = await addRepository();
    const port = (await rpc.call("instances.start", { project, id: first.id })).upstreamPort!;
    expect((await engine.stop()).code).toBe(0);
    expect(await answers(port)).toBe(false);
  });

  it.skipIf(process.platform === "win32")("runs the setup command and the dev server, with everything they start, at low priority and leaves the engine at its own", async () => {
    const root = await makeRepo("Niced", { "install.js": 'require("node:fs").writeFileSync("installed.txt", String(require("node:os").getPriority()));\n' });
    const engine = await startEngine({ env: await repoEngineEnv() });
    const rpc = await engine.rpc();
    const added = await rpc.call("repositories.add", { path: root });
    const first = await settled(rpc, added.name, added.instance.id);
    const normal = getPriority();
    const low = Math.min(19, normal + 10);
    expect(await readFile(join(first.worktree, "installed.txt"), "utf8")).toBe(String(low));

    const live = await rpc.call("instances.start", { project: added.name, id: first.id });
    expect(live.log).toContain("$ npm run dev -- --port");
    const { pid } = await info(live.upstreamPort!);
    const [ppid, pgid] = execFileSync("ps", ["-o", "ppid=,pgid=", "-p", String(pid)], { encoding: "utf8" }).trim().split(/\s+/).map(Number);
    expect(pid).not.toBe(pgid);
    expect(ppid).not.toBe(engine.pid);
    expect(getPriority(pid)).toBe(low);
    expect(getPriority(pgid!)).toBe(low);
    expect(getPriority(engine.pid)).toBe(normal);
  });

  it.skipIf(process.platform === "win32")("sweeps a dev server a dead engine left behind on the next start", async () => {
    const { engine, rpc, project, first } = await addRepository();
    const port = (await rpc.call("instances.start", { project, id: first.id })).upstreamPort!;
    const { pid } = await info(port);
    const group = execFileSync("ps", ["-o", "pgid=", "-p", String(pid)], { encoding: "utf8" }).trim();
    for (const line of execFileSync("ps", ["-axww", "-o", "pid=,command="], { encoding: "utf8" }).split("\n")) {
      const match = /^\s*(\d+)\s+(.*)$/.exec(line);
      if (match && match[2]!.includes("unframed-reaper") && match[2]!.split(/\s+/).includes(`kill:${group}`)) process.kill(Number(match[1]), "SIGKILL");
    }
    await engine.stop("SIGKILL");
    await new Promise((resolve) => setTimeout(resolve, 500));
    expect(await answers(port)).toBe(true);

    const next = await startEngine({ dataDir: engine.dataDir, env: await repoEngineEnv() });
    await next.rpc();
    await eventually(() => answers(port), (open) => !open, 10_000);
    expect(await (await next.rpc()).call("instances.status", { project, id: first.id })).toMatchObject({ state: "stopped", upstreamPort: null });
  });
});

const goneOrZombie = (pid: number): boolean => {
  try {
    return execFileSync("ps", ["-o", "stat=", "-p", String(pid)], { encoding: "utf8" }).trim().startsWith("Z");
  } catch {
    return true;
  }
};

const listeningOn = (port: number): number[] => {
  try {
    return execFileSync("lsof", ["-nP", "-t", `-iTCP:${port}`, "-sTCP:LISTEN"], { encoding: "utf8" }).split(/\s+/).filter((pid) => /^\d+$/.test(pid)).map(Number);
  } catch {
    return [];
  }
};

const serveThenRecord = (pidFile: string): string =>
  `require("node:http").createServer((req, res) => res.end("ok")).listen(Number(process.env.PORT), "127.0.0.1", () => require("node:fs").writeFileSync(${JSON.stringify(pidFile)}, String(process.pid)));`;

const handOff = (code: string): string => {
  const launch = `require("node:child_process").spawn(process.execPath, ["-e", ${JSON.stringify(code)}], { detached: true, stdio: "ignore" }).unref();`;
  return `require("node:child_process").spawn(process.execPath, ["-e", ${JSON.stringify(launch)}], { detached: true, stdio: "ignore" }).unref();`;
};

const runTracked = (dir: string, command: string, port: number) =>
  spawnTracked({ command, cwd: dir, env: { ...process.env, PORT: String(port) } as Record<string, string>, pidFile: join(dir, "pids", "run.json"), ports: [port], onOutput: () => undefined });

describe("an Instance's processes", () => {
  it.skipIf(process.platform === "win32")("has killed a daemon its run command left behind on the Instance's port by the time a stop returns, when the command already exited on its own", async () => {
    const dir = await mkdtemp(join(tmpdir(), "unframed-exited-"));
    const daemonPid = join(dir, "daemon");
    const port = await freePort();
    const script = join(dir, "run.js");
    await writeFile(
      script,
      `const fs = require("node:fs");
const child = require("node:child_process").spawn(process.execPath, ["-e", ${JSON.stringify(serveThenRecord(daemonPid))}], { detached: true, stdio: "ignore" });
child.unref();
const wait = () => (fs.existsSync(${JSON.stringify(daemonPid)}) ? process.exit(0) : setTimeout(wait, 20));
wait();`,
    );
    const tracked = runTracked(dir, `"${process.execPath}" "${script}"`, port);
    const daemon = Number(await eventually(() => readFile(daemonPid, "utf8").catch(() => ""), (text) => text !== ""));
    try {
      while (!tracked.hasExited()) await new Promise((resolve) => setTimeout(resolve, 5));
      await stopTracked(tracked, 1_000);
      expect(goneOrZombie(daemon)).toBe(true);
    } finally {
      if (isAlive(daemon)) process.kill(daemon, "SIGKILL");
    }
  });

  it.skipIf(process.platform === "win32")("stops a daemon its run command launches on the Instance's port outside its group while stopping", async () => {
    const dir = await mkdtemp(join(tmpdir(), "unframed-stopping-"));
    const daemonPid = join(dir, "daemon");
    const ready = join(dir, "ready");
    const port = await freePort();
    const script = join(dir, "run.js");
    await writeFile(
      script,
      `const fs = require("node:fs");
process.on("SIGTERM", () => {
  server.close();
  require("node:child_process").spawn(process.execPath, ["-e", ${JSON.stringify(serveThenRecord(daemonPid))}], { detached: true, stdio: "ignore" });
  const wait = () => (fs.existsSync(${JSON.stringify(daemonPid)}) ? process.exit(0) : setTimeout(wait, 20));
  wait();
});
const server = require("node:http").createServer((req, res) => res.end("ok")).listen(Number(process.env.PORT), "127.0.0.1", () => fs.writeFileSync(${JSON.stringify(ready)}, "1"));`,
    );
    const tracked = runTracked(dir, `"${process.execPath}" "${script}"`, port);
    await eventually(() => readFile(ready, "utf8").catch(() => ""), (text) => text !== "");
    try {
      await stopTracked(tracked, 2_000);
      expect(goneOrZombie(Number(await readFile(daemonPid, "utf8")))).toBe(true);
    } finally {
      const daemon = Number(await readFile(daemonPid, "utf8").catch(() => "0"));
      if (daemon > 0 && isAlive(daemon)) process.kill(daemon, "SIGKILL");
    }
  });

  it.skipIf(process.platform === "win32")("leaves running a daemon its run command started off the Instance's port, and the shell under it, since the person may use them too", async () => {
    const dir = await mkdtemp(join(tmpdir(), "unframed-shared-"));
    const daemonPid = join(dir, "daemon");
    const shellPid = join(dir, "shell");
    const ready = join(dir, "ready");
    const port = await freePort();
    const daemonCode = `const shell = require("node:child_process").spawn("/bin/sh", ["-c", "sleep 60; true"], { env: { PATH: process.env.PATH }, stdio: "ignore" });
require("node:fs").writeFileSync(${JSON.stringify(shellPid)}, String(shell.pid));
require("node:fs").writeFileSync(${JSON.stringify(daemonPid)}, String(process.pid));
setInterval(() => undefined, 1000);`;
    const script = join(dir, "run.js");
    await writeFile(
      script,
      `${handOff(daemonCode)}
require("node:http").createServer((req, res) => res.end("ok")).listen(Number(process.env.PORT), "127.0.0.1", () => require("node:fs").writeFileSync(${JSON.stringify(ready)}, "1"));`,
    );
    const tracked = runTracked(dir, `"${process.execPath}" "${script}"`, port);
    const pids: number[] = [];
    try {
      await eventually(() => readFile(ready, "utf8").catch(() => ""), (text) => text !== "");
      pids.push(Number(await eventually(() => readFile(daemonPid, "utf8").catch(() => ""), (text) => text !== "")), Number(await readFile(shellPid, "utf8")));
      expect(await stopTracked(tracked, 2_000)).toBeUndefined();
      expect(await answers(port)).toBe(false);
      expect(pids.map(goneOrZombie)).toEqual([false, false]);
    } finally {
      for (const pid of pids) if (isAlive(pid)) process.kill(pid, "SIGKILL");
    }
  });

  it.skipIf(process.platform === "win32")("stops a daemon its run command started on the Instance's port but never a process under it that does not carry the run's mark", async () => {
    const dir = await mkdtemp(join(tmpdir(), "unframed-unmarked-"));
    const daemonPid = join(dir, "daemon");
    const shellPid = join(dir, "shell");
    const port = await freePort();
    const daemonCode = `const shell = require("node:child_process").spawn("/bin/sh", ["-c", "sleep 60; true"], { env: { PATH: process.env.PATH }, stdio: "ignore" });
require("node:fs").writeFileSync(${JSON.stringify(shellPid)}, String(shell.pid));
${serveThenRecord(daemonPid)}`;
    const script = join(dir, "run.js");
    await writeFile(script, `${handOff(daemonCode)}\nsetInterval(() => undefined, 1000);`);
    const tracked = runTracked(dir, `"${process.execPath}" "${script}"`, port);
    const pids: number[] = [];
    try {
      pids.push(Number(await eventually(() => readFile(daemonPid, "utf8").catch(() => ""), (text) => text !== "")), Number(await readFile(shellPid, "utf8")));
      await stopTracked(tracked, 2_000);
      expect(pids.map(goneOrZombie)).toEqual([true, false]);
    } finally {
      for (const pid of pids) if (isAlive(pid)) process.kill(pid, "SIGKILL");
    }
  });

  it.skipIf(process.platform === "win32")("stops a server its run command starts on the Instance's port while stopping that carries the run's mark only as an open file", async () => {
    const dir = await mkdtemp(join(tmpdir(), "unframed-markfile-"));
    const daemonPid = join(dir, "daemon");
    const ready = join(dir, "ready");
    const port = await freePort();
    await writeFile(join(dir, "server.js"), serveThenRecord(daemonPid));
    const launch = `env -u UNFRAMED_INSTANCE_RUN /usr/bin/perl -MPOSIX -e 'POSIX::setsid(); exec @ARGV' "${process.execPath}" server.js </dev/null >/dev/null 2>&1`;
    const tracked = runTracked(dir, `trap '( ${launch.replaceAll("'", "'\\''")} & ); while [ ! -s "${daemonPid}" ]; do sleep 0.05; done; exit 0' TERM; echo 1 > "${ready}"; while :; do sleep 1; done`, port);
    let daemon: number | undefined;
    try {
      await eventually(() => readFile(ready, "utf8").catch(() => ""), (text) => text !== "");
      await stopTracked(tracked, 5_000);
      daemon = Number(await readFile(daemonPid, "utf8"));
      expect(goneOrZombie(daemon)).toBe(true);
      expect(await answers(port)).toBe(false);
    } finally {
      if (daemon !== undefined && isAlive(daemon)) process.kill(daemon, "SIGKILL");
    }
  });

  it.skipIf(process.platform === "win32")("stops a system program its run command hands to the init process on the Instance's port, whose environment the system may hide", async () => {
    const dir = await mkdtemp(join(tmpdir(), "unframed-system-"));
    const daemonPid = join(dir, "daemon");
    const port = await freePort();
    const serve = `use POSIX; use IO::Socket::INET; POSIX::setsid(); my $s = IO::Socket::INET->new(LocalAddr => "127.0.0.1", LocalPort => $ENV{PORT}, Listen => 5, ReuseAddr => 1) or die; open(my $f, ">", $ARGV[0]); print $f $$; close $f; while (my $c = $s->accept) { print $c "HTTP/1.0 200 OK\\r\\n\\r\\nok"; close $c }`;
    await writeFile(join(dir, "serve.pl"), serve);
    const tracked = runTracked(dir, `( /usr/bin/perl serve.pl "${daemonPid}" </dev/null >/dev/null 2>&1 & ); while :; do sleep 1; done`, port);
    const daemon = Number(await eventually(() => readFile(daemonPid, "utf8").catch(() => ""), (text) => text !== ""));
    try {
      expect(await answers(port)).toBe(true);
      await stopTracked(tracked, 2_000);
      expect(goneOrZombie(daemon)).toBe(true);
    } finally {
      if (isAlive(daemon)) process.kill(daemon, "SIGKILL");
    }
  });

  it.skipIf(process.platform === "win32")("names the shell loop its run command started that starts the server again, and leaves that loop running", async () => {
    const dir = await mkdtemp(join(tmpdir(), "unframed-loop-"));
    const loopPid = join(dir, "loop");
    const port = await freePort();
    await writeFile(join(dir, "server.js"), `require("node:http").createServer((req, res) => res.end("ok")).listen(Number(process.env.PORT), "127.0.0.1");`);
    await writeFile(join(dir, "loop.sh"), `echo $$ > "${loopPid}"\nwhile :; do "${process.execPath}" "${join(dir, "server.js")}"; sleep 0.1; done\n`);
    const tracked = runTracked(dir, `( /usr/bin/perl -MPOSIX -e 'POSIX::setsid(); exec "/bin/bash", $ARGV[0]' loop.sh </dev/null >/dev/null 2>&1 & ); while :; do sleep 1; done`, port);
    const loop = Number(await eventually(() => readFile(loopPid, "utf8").catch(() => ""), (text) => text.trim() !== ""));
    try {
      await eventually(() => answers(port), Boolean);
      expect(await stopTracked(tracked, 2_000)).toEqual({ kind: "restarted", supervisor: "bash", app: "node" });
      expect(goneOrZombie(loop)).toBe(false);
    } finally {
      if (isAlive(loop)) process.kill(loop, "SIGKILL");
      for (const pid of listeningOn(port)) process.kill(pid, "SIGKILL");
    }
  });

  it.skipIf(process.platform === "win32")("reports no restart after a stop that leaves running a worker the run's shell started beside the server", async () => {
    const dir = await mkdtemp(join(tmpdir(), "unframed-sibling-"));
    const workerPid = join(dir, "worker");
    const port = await freePort();
    await writeFile(join(dir, "server.js"), `require("node:http").createServer((req, res) => res.end("ok")).listen(Number(process.env.PORT), "127.0.0.1");`);
    await writeFile(join(dir, "worker.js"), `require("node:fs").writeFileSync(${JSON.stringify(workerPid)}, String(process.pid)); setInterval(() => undefined, 1000);`);
    await writeFile(join(dir, "both.sh"), `"${process.execPath}" "${join(dir, "worker.js")}" &\n"${process.execPath}" "${join(dir, "server.js")}"\nwait\n`);
    const tracked = runTracked(dir, `( /usr/bin/perl -MPOSIX -e 'POSIX::setsid(); exec "/bin/bash", $ARGV[0]' both.sh </dev/null >/dev/null 2>&1 & ); while :; do sleep 1; done`, port);
    const worker = Number(await eventually(() => readFile(workerPid, "utf8").catch(() => ""), (text) => text.trim() !== ""));
    try {
      await eventually(() => answers(port), Boolean);
      expect(await stopTracked(tracked, 2_000)).toBeUndefined();
      expect(await answers(port)).toBe(false);
      expect(goneOrZombie(worker)).toBe(false);
    } finally {
      if (isAlive(worker)) process.kill(worker, "SIGKILL");
      for (const pid of listeningOn(port)) process.kill(pid, "SIGKILL");
    }
  });

  it.skipIf(process.platform === "win32")("leaves running a server its run command started in a terminal on the Instance's port, and names it", async () => {
    const dir = await mkdtemp(join(tmpdir(), "unframed-terminal-"));
    const port = await freePort();
    const server = join(dir, "server.js");
    await writeFile(server, `require("node:http").createServer((req, res) => res.end("ok")).listen(Number(process.env.PORT), "127.0.0.1");`);
    const inTerminal =
      process.platform === "darwin"
        ? `script -q /dev/null "${process.execPath}" "${server}"`
        : `python3 -c 'import pty, sys; pty.spawn(sys.argv[1:])' "${process.execPath}" "${server}"`;
    const tracked = runTracked(dir, `( /usr/bin/perl -MPOSIX -e 'POSIX::setsid(); exec @ARGV' ${inTerminal} </dev/null >/dev/null 2>&1 & ); while :; do sleep 1; done`, port);
    let left: number[] = [];
    try {
      await eventually(() => answers(port), Boolean);
      left = listeningOn(port);
      expect(await stopTracked(tracked, 2_000)).toEqual({ kind: "left", app: "node", port });
      expect(await answers(port)).toBe(true);
    } finally {
      for (const pid of left) if (isAlive(pid)) process.kill(pid, "SIGKILL");
    }
  });

  it.skipIf(process.platform === "win32")("leaves alone the process behind a pid file that recorded no start time, even when the start time cannot be read", async () => {
    const dir = await mkdtemp(join(tmpdir(), "unframed-sweep-"));
    const pidDir = join(dir, "instance-pids");
    await mkdir(pidDir);
    const bystander = spawn(process.execPath, ["-e", "setInterval(() => undefined, 1000)"], { detached: true, stdio: "ignore" });
    const path = process.env.PATH;
    try {
      await writeFile(join(pidDir, "run.json"), JSON.stringify({ pid: bystander.pid, mark: "0123456789abcdef" }));
      process.env.PATH = join(dir, "no-programs");
      await sweepLeftovers(pidDir);
      process.env.PATH = path;
      expect(goneOrZombie(bystander.pid!)).toBe(false);
    } finally {
      process.env.PATH = path;
      bystander.kill("SIGKILL");
    }
  });
});
