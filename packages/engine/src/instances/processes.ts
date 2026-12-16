import { execFile, execFileSync, spawn, type ChildProcess, type SpawnOptions } from "node:child_process";
import { randomBytes } from "node:crypto";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { readdir, readFile, rm } from "node:fs/promises";
import net from "node:net";
import { join } from "node:path";
import { instanceProcesses, parseProcessTable, portHolder, restartedBy, type ProcessRow, type Restarter } from "@unframed/domain";
import { isAlive, killGroup, spawnReaper, type Reaper } from "../lifeline.ts";
import { atLowPriority } from "../lowPriority.ts";

const unix = process.platform !== "win32";
const linux = process.platform === "linux";
const REAPER_GRACE_MS = 2_000;
const EXIT_FLUSH_MS = 200;
const PROBE_TIMEOUT_MS = 300;
const LOOPBACK_HOSTS = ["127.0.0.1", "::1"] as const;
const LOOKUP_TIMEOUT_MS = 5_000;
const DAEMON_POLL_MS = 100;
const RESTART_SETTLE_MS = 500;
const RUN_MARK = "UNFRAMED_INSTANCE_RUN";
const MARK_VALUE = new RegExp(`(?:^|[\\s\\0])${RUN_MARK}=([0-9a-f]+)(?=[\\s\\0]|$)`, "g");

export interface Tracked {
  readonly child: ChildProcess;
  readonly mark: string;
  readonly exited: Promise<number | null>;
  readonly hasExited: () => boolean;
  readonly claim: () => void;
}

const startTimeOf = (pid: number): string | undefined => {
  if (!unix) return undefined;
  try {
    return execFileSync("ps", ["-o", "lstart=", "-p", String(pid)], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim() || undefined;
  } catch {
    return undefined;
  }
};

const output = (file: string, args: ReadonlyArray<string>): Promise<string> =>
  new Promise((resolve) => {
    if (!unix) return resolve("");
    execFile(file, args, { maxBuffer: 64 * 1024 * 1024, timeout: LOOKUP_TIMEOUT_MS }, (error, stdout) => resolve(error === null || (error.code === 1 && error.killed !== true) ? stdout : ""));
  });

export const processTable = (): Promise<string> => output("ps", ["-A", "-ww", "-o", "pid=,ppid=,pgid=,rss=,args="]);

const markIn = (text: string): string | undefined => [...text.matchAll(MARK_VALUE)].at(-1)?.[1];

const markOf = async (pid: number): Promise<string | undefined> =>
  markIn(linux ? await readFile(`/proc/${pid}/environ`, "latin1").catch(() => "") : await output("ps", ["-ww", "-E", "-o", "command=", "-p", String(pid)]));

const markCandidates = async (rows: ReadonlyArray<ProcessRow>): Promise<number[]> => {
  if (linux) return rows.map((row) => row.pid);
  const known = new Set(rows.map((row) => row.pid));
  const found = new Set<number>();
  let current: number | undefined;
  for (const line of (await output("ps", ["-A", "-ww", "-E", "-o", "pid=,command="])).split("\n")) {
    const pid = Number(/^\s*(\d+)\s/.exec(line)?.[1]);
    if (known.has(pid)) current = pid;
    if (current !== undefined && line.includes(`${RUN_MARK}=`)) found.add(current);
  }
  return [...found];
};

const markedAmong = async (marks: ReadonlySet<string>, rows: ReadonlyArray<ProcessRow>, pids?: ReadonlyArray<number>): Promise<Map<number, string>> => {
  const found = new Map<number, string>();
  if (!unix || marks.size === 0) return found;
  await Promise.all(
    (pids ?? (await markCandidates(rows))).map(async (pid) => {
      const mark = await markOf(pid);
      if (mark !== undefined && marks.has(mark)) found.set(pid, mark);
    }),
  );
  return found;
};

const lineage = (rows: ReadonlyArray<ProcessRow>, pids: ReadonlyArray<number>): number[] => {
  const parents = new Map(rows.map((row) => [row.pid, row.ppid]));
  const seen = new Set<number>();
  for (const start of pids) for (let pid = start; pid > 1 && !seen.has(pid); pid = parents.get(pid) ?? 0) seen.add(pid);
  return [...seen];
};

const outsideGroup = async (root: number, mark: string, otherRoots: ReadonlyArray<number>, rootAlive = true): Promise<{ readonly rows: ProcessRow[]; readonly pids: Set<number> }> => {
  const rows = parseProcessTable(await processTable());
  const marked = await markedAmong(new Set([mark]), rows);
  const groups = new Map(rows.map((row) => [row.pid, row.pgid]));
  const pids = new Set([...instanceProcesses(rows, rootAlive ? root : undefined, new Set(marked.keys()), otherRoots)].filter((pid) => pid !== process.pid && groups.get(pid) !== root));
  return { rows, pids };
};

const signalAll = (pids: Iterable<number>, signal: NodeJS.Signals): void => {
  for (const pid of pids) {
    try {
      process.kill(pid, signal);
    } catch {
      continue;
    }
  }
};

const validPid = (pid: number): boolean => Number.isInteger(pid) && pid > 1;

const signalGroup = (child: ChildProcess, signal: NodeJS.Signals): void => {
  if (unix && child.pid !== undefined) {
    try {
      process.kill(-child.pid, signal);
      return;
    } catch {
      return;
    }
  }
  child.kill(signal);
};

export const spawnTracked = (input: {
  readonly command: string;
  readonly cwd: string;
  readonly env: Record<string, string>;
  readonly pidFile: string;
  readonly onOutput: (chunk: string) => void;
}): Tracked => {
  const mark = randomBytes(16).toString("hex");
  const options = { cwd: input.cwd, env: { ...input.env, [RUN_MARK]: mark }, detached: unix, stdio: ["ignore", "pipe", "pipe"] } satisfies SpawnOptions;
  const shell = atLowPriority("/bin/sh", ["-c", input.command]);
  const child = unix ? spawn(shell.file, shell.args, options) : spawn(input.command, { ...options, shell: true });
  let reaper: Reaper | undefined;
  const pid = child.pid;
  if (pid !== undefined) {
    reaper = spawnReaper({ kill: [pid], graceMs: REAPER_GRACE_MS });
    try {
      mkdirSync(join(input.pidFile, ".."), { recursive: true });
      writeFileSync(input.pidFile, JSON.stringify({ pid, started: startTimeOf(pid), mark }));
    } catch {
      rmSync(input.pidFile, { force: true });
    }
  }
  child.stdout?.setEncoding("utf8").on("data", input.onOutput);
  child.stderr?.setEncoding("utf8").on("data", input.onOutput);
  let done = false;
  let claimed = false;
  const exited = new Promise<number | null>((resolve) => {
    let code: number | null = null;
    const finish = () => {
      if (done) return;
      done = true;
      if (unix && pid !== undefined) killGroup(pid);
      const leftovers = claimed || !unix || pid === undefined ? Promise.resolve(new Set<number>()) : outsideGroup(pid, mark, [], false).then(({ pids }) => pids);
      void leftovers.then((pids) => {
        signalAll(pids, "SIGKILL");
        rmSync(input.pidFile, { force: true });
        reaper?.dismiss();
        resolve(code);
      });
    };
    child.once("exit", (exitCode) => {
      code = exitCode;
      setTimeout(finish, EXIT_FLUSH_MS);
    });
    child.once("close", (exitCode) => {
      code = exitCode ?? code;
      finish();
    });
    child.once("error", (error) => {
      input.onOutput(`${error.message}\n`);
      finish();
    });
  });
  return { child, mark, exited, hasExited: () => done, claim: () => (claimed = true) };
};

const allGone = async (pids: ReadonlySet<number>, until: Promise<"late">): Promise<void> => {
  let late = false;
  void until.then(() => (late = true));
  while (!late && [...pids].some(isAlive)) await new Promise((resolve) => setTimeout(resolve, DAEMON_POLL_MS));
};

export const stopTracked = async (tracked: Tracked, graceMs: number, otherRoots: ReadonlyArray<number> = []): Promise<Restarter | undefined> => {
  if (tracked.hasExited()) {
    await tracked.exited;
    return undefined;
  }
  tracked.claim();
  const root = tracked.child.pid;
  const daemons = unix && root !== undefined ? (await outsideGroup(root, tracked.mark, otherRoots)).pids : new Set<number>();
  signalGroup(tracked.child, "SIGTERM");
  signalAll(daemons, "SIGTERM");
  let timer: NodeJS.Timeout | undefined;
  const late = new Promise<"late">((resolve) => (timer = setTimeout(() => resolve("late"), graceMs)));
  const outcome = await Promise.race([Promise.all([tracked.exited, allGone(daemons, late)]), late]);
  clearTimeout(timer);
  if (outcome === "late") signalGroup(tracked.child, "SIGKILL");
  await tracked.exited;
  if (!unix || root === undefined) return undefined;
  const leftovers = (await outsideGroup(root, tracked.mark, otherRoots, false)).pids;
  if (daemons.size === 0 && leftovers.size === 0) return undefined;
  signalAll(leftovers, "SIGKILL");
  await new Promise((resolve) => setTimeout(resolve, RESTART_SETTLE_MS));
  const after = await outsideGroup(root, tracked.mark, otherRoots, false);
  return restartedBy(after.rows, after.pids);
};

export const sweepLeftovers = async (pidDir: string): Promise<void> => {
  const names = await readdir(pidDir).catch(() => []);
  const runs = await Promise.all(
    names.map(async (name) => {
      const path = join(pidDir, name);
      try {
        return JSON.parse(await readFile(path, "utf8")) as { pid: number; started?: string; mark?: string };
      } catch {
        return undefined;
      } finally {
        await rm(path, { force: true });
      }
    }),
  );
  const found = runs.flatMap((run) => (run !== undefined && validPid(run.pid) ? [run] : []));
  if (found.length === 0) return;
  const rows = parseProcessTable(await processTable());
  const marked = await markedAmong(new Set(found.flatMap((run) => run.mark ?? [])), rows);
  for (const { pid, started, mark } of found) {
    const same = started !== undefined && isAlive(pid) && startTimeOf(pid) === started;
    const own = instanceProcesses(rows, same ? pid : undefined, new Set([...marked].flatMap(([each, value]) => (value === mark ? [each] : []))));
    if (same) killGroup(pid);
    signalAll([...own].filter((each) => each !== process.pid), "SIGKILL");
  }
};

const listenOnce = (): Promise<number> =>
  new Promise((resolve, reject) => {
    const server = net.createServer();
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      const port = typeof address === "object" && address !== null ? address.port : 0;
      server.close(() => resolve(port));
    });
  });

export const freePort = async (reserved: ReadonlySet<number>): Promise<number> => {
  for (;;) {
    const port = await listenOnce();
    if (!reserved.has(port)) return port;
  }
};

const connects = (host: string, port: number): Promise<boolean> =>
  new Promise((resolve) => {
    const socket = net.connect({ host, port });
    const done = (value: boolean) => {
      socket.destroy();
      resolve(value);
    };
    socket.setTimeout(PROBE_TIMEOUT_MS);
    socket.once("connect", () => done(true));
    socket.once("error", () => done(false));
    socket.once("timeout", () => done(false));
  });

export const listeningHost = async (port: number): Promise<string | undefined> => {
  for (const host of LOOPBACK_HOSTS) if (await connects(host, port)) return host;
  return undefined;
};

export const answers = async (port: number): Promise<boolean> => (await listeningHost(port)) !== undefined;

const listenerPids = async (port: number): Promise<number[]> =>
  (await output("lsof", ["-nP", "-t", `-iTCP:${port}`, "-sTCP:LISTEN"])).split(/\s+/).filter((pid) => /^\d+$/.test(pid)).map(Number);

export const heldByOther = async (port: number, tracked: Tracked, otherRoots: ReadonlyArray<number>): Promise<string | undefined> => {
  const root = tracked.child.pid;
  if (root === undefined) return undefined;
  const listeners = await listenerPids(port);
  if (listeners.length === 0) return undefined;
  const rows = parseProcessTable(await processTable());
  const marked = await markedAmong(new Set([tracked.mark]), rows, lineage(rows, listeners));
  return portHolder(rows, root, listeners, otherRoots, new Set(marked.keys()));
};
