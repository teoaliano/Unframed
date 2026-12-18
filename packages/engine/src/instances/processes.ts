import { execFile, execFileSync, spawn, type ChildProcess, type SpawnOptions } from "node:child_process";
import { randomBytes } from "node:crypto";
import { closeSync, mkdirSync, openSync, rmSync, writeFileSync } from "node:fs";
import { readdir, readFile, rm } from "node:fs/promises";
import net from "node:net";
import { dirname, join } from "node:path";
import { instanceProcesses, leftListening, parseProcessTable, portHolder, restartedBy, type ProcessRow, type RunEvidence } from "@unframed/domain";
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
  readonly markFile: string | undefined;
  readonly ports: ReadonlySet<number>;
  readonly exited: Promise<number | null>;
  readonly hasExited: () => boolean;
  readonly claim: () => void;
  readonly holdsPort: (port: number) => void;
}

export interface StoppedRun {
  readonly mark: string;
  readonly ports: ReadonlyArray<number>;
}

interface Strays {
  readonly stopped: ReadonlyArray<{ readonly app: string; readonly port: number }>;
  readonly remembered: ReadonlyArray<StoppedRun>;
}

export type AfterStop = { readonly kind: "restarted"; readonly supervisor: string; readonly app: string } | { readonly kind: "left"; readonly app: string; readonly port: number };

interface Recorded {
  readonly pid?: number;
  readonly started?: string | undefined;
  readonly mark?: string;
  readonly ports?: ReadonlyArray<number>;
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

export const processTable = (): Promise<string> => output("ps", ["-A", "-ww", "-o", "pid=,ppid=,pgid=,rss=,tty=,args="]);

const pidsIn = (text: string): number[] => text.split(/\s+/).filter((pid) => /^\d+$/.test(pid)).map(Number);

const markFileOf = (pidDir: string, mark: string): string | undefined => (/^[0-9a-f]+$/.test(mark) ? join(pidDir, `${mark}.mark`) : undefined);

const stoppedFileOf = (pidDir: string, mark: string): string | undefined => (/^[0-9a-f]+$/.test(mark) ? join(pidDir, `stopped-${mark}.json`) : undefined);

const forgetStoppedRun = (pidDir: string, run: StoppedRun): void => {
  const file = stoppedFileOf(pidDir, run.mark);
  if (file !== undefined) rmSync(file, { force: true });
};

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

const holdersOf = async (markFile: string | undefined): Promise<number[]> => (markFile === undefined ? [] : pidsIn(await output("lsof", ["-t", "--", markFile])));

const markedBy = async (mark: string, markFile: string | undefined, rows: ReadonlyArray<ProcessRow>, pids?: ReadonlyArray<number>): Promise<Set<number>> => {
  const [inEnvironment, holding] = await Promise.all([markedAmong(new Set([mark]), rows, pids), holdersOf(markFile)]);
  return new Set([...inEnvironment.keys(), ...holding]);
};

const listenerPids = async (port: number): Promise<number[]> => pidsIn(await output("lsof", ["-nP", "-t", `-iTCP:${port}`, "-sTCP:LISTEN"]));

const listenersOn = async (ports: Iterable<number>): Promise<Map<number, number[]>> => new Map(await Promise.all([...ports].map(async (port) => [port, await listenerPids(port)] as const)));

const lineage = (rows: ReadonlyArray<ProcessRow>, pids: ReadonlyArray<number>): number[] => {
  const parents = new Map(rows.map((row) => [row.pid, row.ppid]));
  const seen = new Set<number>();
  for (const start of pids) for (let pid = start; pid > 1 && !seen.has(pid); pid = parents.get(pid) ?? 0) seen.add(pid);
  return [...seen];
};

interface Scan {
  readonly rows: ProcessRow[];
  readonly listeners: Map<number, number[]>;
  readonly evidence: RunEvidence;
}

const scan = async (mark: string, markFile: string | undefined, ports: ReadonlySet<number>, root: number | undefined, otherRoots: ReadonlyArray<number>): Promise<Scan> => {
  const rows = parseProcessTable(await processTable());
  const [marked, listeners] = await Promise.all([markedBy(mark, markFile, rows), listenersOn(ports)]);
  return { rows, listeners, evidence: { root, marked, listeners: [...listeners.values()].flat(), otherRoots } };
};

const outsideGroup = (found: Scan, group: number): ProcessRow[] => {
  const own = instanceProcesses(found.rows, found.evidence);
  return found.rows.filter((row) => own.has(row.pid) && row.pid !== process.pid && row.pgid !== group);
};

const leftOn = (found: Scan): AfterStop | undefined => {
  for (const [port, listeners] of found.listeners) {
    const app = leftListening(found.rows, { ...found.evidence, listeners });
    if (app !== undefined) return { kind: "left", app, port };
  }
  return undefined;
};

const signalAll = (rows: Iterable<ProcessRow>, signal: NodeJS.Signals): void => {
  for (const { pid } of rows) {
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

const markFileFor = (pidFile: string, mark: string): { readonly path: string | undefined; readonly fd: number | undefined } => {
  const path = unix ? markFileOf(dirname(pidFile), mark) : undefined;
  if (path === undefined) return { path, fd: undefined };
  try {
    mkdirSync(dirname(pidFile), { recursive: true });
    writeFileSync(path, "");
    return { path, fd: openSync(path, "r") };
  } catch {
    return { path: undefined, fd: undefined };
  }
};

export const spawnTracked = (input: {
  readonly command: string;
  readonly cwd: string;
  readonly env: Record<string, string>;
  readonly pidFile: string;
  readonly ports?: ReadonlyArray<number>;
  readonly onOutput: (chunk: string) => void;
}): Tracked => {
  const mark = randomBytes(16).toString("hex");
  const ports = new Set(input.ports ?? []);
  const markFile = markFileFor(input.pidFile, mark);
  const stdio: SpawnOptions["stdio"] = markFile.fd === undefined ? ["ignore", "pipe", "pipe"] : ["ignore", "pipe", "pipe", markFile.fd];
  const options = { cwd: input.cwd, env: { ...input.env, [RUN_MARK]: mark }, detached: unix, stdio } satisfies SpawnOptions;
  const shell = atLowPriority("/bin/sh", ["-c", input.command]);
  const child = unix ? spawn(shell.file, shell.args, options) : spawn(input.command, { ...options, shell: true });
  if (markFile.fd !== undefined) closeSync(markFile.fd);
  let reaper: Reaper | undefined;
  const pid = child.pid;
  const started = pid === undefined ? undefined : startTimeOf(pid);
  const write = (file: string | undefined, recorded: Recorded) => {
    if (file === undefined) return;
    try {
      mkdirSync(dirname(file), { recursive: true });
      writeFileSync(file, JSON.stringify(recorded));
    } catch {
      rmSync(file, { force: true });
    }
  };
  const record = () => {
    if (pid !== undefined) write(input.pidFile, { pid, started, mark, ports: [...ports] });
  };
  if (pid !== undefined) {
    reaper = spawnReaper({ kill: [pid], graceMs: REAPER_GRACE_MS });
    record();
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
      const leftovers = claimed || !unix || pid === undefined ? Promise.resolve([]) : scan(mark, markFile.path, ports, undefined, []).then((found) => outsideGroup(found, pid));
      void leftovers.then((rows) => {
        signalAll(rows, "SIGKILL");
        rmSync(input.pidFile, { force: true });
        if (ports.size > 0) write(stoppedFileOf(dirname(input.pidFile), mark), { mark, ports: [...ports] });
        if (!claimed) forgetMark(markFile.path);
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
  const holdsPort = (port: number) => {
    if (ports.has(port)) return;
    ports.add(port);
    if (!done) record();
  };
  return { child, mark, markFile: markFile.path, ports, exited, hasExited: () => done, claim: () => (claimed = true), holdsPort };
};

const forgetMark = (markFile: string | undefined): void => {
  if (markFile !== undefined) rmSync(markFile, { force: true });
};

const allGone = async (rows: ReadonlyArray<ProcessRow>, until: Promise<"late">): Promise<void> => {
  let late = false;
  void until.then(() => (late = true));
  while (!late && rows.some((row) => isAlive(row.pid))) await new Promise((resolve) => setTimeout(resolve, DAEMON_POLL_MS));
};

export const stopTracked = async (tracked: Tracked, graceMs: number, otherRoots: ReadonlyArray<number> = []): Promise<AfterStop | undefined> => {
  try {
    return await stopAndLook(tracked, graceMs, otherRoots);
  } finally {
    forgetMark(tracked.markFile);
  }
};

const stopAndLook = async (tracked: Tracked, graceMs: number, otherRoots: ReadonlyArray<number>): Promise<AfterStop | undefined> => {
  if (tracked.hasExited()) {
    await tracked.exited;
    return undefined;
  }
  tracked.claim();
  const root = tracked.child.pid;
  const look = (alive: boolean) => scan(tracked.mark, tracked.markFile, tracked.ports, alive ? root : undefined, otherRoots);
  const before = unix && root !== undefined ? await look(true) : undefined;
  const daemons = before === undefined || root === undefined ? [] : outsideGroup(before, root);
  signalGroup(tracked.child, "SIGTERM");
  signalAll(daemons, "SIGTERM");
  let timer: NodeJS.Timeout | undefined;
  const late = new Promise<"late">((resolve) => (timer = setTimeout(() => resolve("late"), graceMs)));
  const outcome = await Promise.race([Promise.all([tracked.exited, allGone(daemons, late)]), late]);
  clearTimeout(timer);
  if (outcome === "late") signalGroup(tracked.child, "SIGKILL");
  await tracked.exited;
  if (!unix || root === undefined) return undefined;
  const after = await look(false);
  const lingering = daemons.filter((row) => after.rows.some((each) => each.pid === row.pid && each.name === row.name));
  const leftovers = outsideGroup(after, root);
  const stopped = [...new Map([...lingering, ...leftovers].map((row) => [row.pid, row])).values()];
  if (daemons.length === 0 && stopped.length === 0) return leftOn(after);
  signalAll(stopped, "SIGKILL");
  await new Promise((resolve) => setTimeout(resolve, RESTART_SETTLE_MS));
  const settled = await look(false);
  const restarter = restartedBy(
    settled.rows,
    [...daemons, ...stopped].filter((row) => row.ppid !== process.pid),
    settled.evidence.marked,
    new Set(before?.rows.map((row) => row.pid)),
  );
  return restarter === undefined ? leftOn(settled) : { kind: "restarted", ...restarter };
};

export const stopStrays = async (pidDir: string, runs: ReadonlyArray<StoppedRun>, graceMs: number, otherRoots: ReadonlyArray<number>): Promise<Strays> => {
  const strays = unix && runs.length > 0 ? await stopStraysOn(runs, graceMs, otherRoots) : { stopped: [], remembered: [] };
  for (const run of runs) if (!strays.remembered.includes(run)) forgetStoppedRun(pidDir, run);
  return strays;
};

const stopStraysOn = async (runs: ReadonlyArray<StoppedRun>, graceMs: number, otherRoots: ReadonlyArray<number>): Promise<Strays> => {
  const rows = parseProcessTable(await processTable());
  const marked = await markedAmong(new Set(runs.map((run) => run.mark)), rows);
  const pidsOf = (run: StoppedRun): number[] => [...marked].flatMap(([pid, mark]) => (mark === run.mark ? [pid] : []));
  const strays = new Map<number, ProcessRow>();
  const stopped: Array<{ readonly app: string; readonly port: number }> = [];
  for (const run of runs) {
    const ofRun = new Set(pidsOf(run));
    if (ofRun.size === 0) continue;
    for (const [port, listeners] of await listenersOn(run.ports)) {
      const own = instanceProcesses(rows, { root: undefined, marked: ofRun, listeners, otherRoots });
      for (const row of rows) if (own.has(row.pid) && row.pid !== process.pid) strays.set(row.pid, row);
      const app = rows.find((row) => listeners.includes(row.pid) && own.has(row.pid))?.name;
      if (app !== undefined) stopped.push({ app, port });
    }
  }
  const doomed = [...strays.values()];
  signalAll(doomed, "SIGTERM");
  let timer: NodeJS.Timeout | undefined;
  const late = new Promise<"late">((resolve) => (timer = setTimeout(() => resolve("late"), graceMs)));
  await allGone(doomed, late);
  clearTimeout(timer);
  signalAll(doomed.filter((row) => isAlive(row.pid)), "SIGKILL");
  return { stopped, remembered: runs.filter((run) => pidsOf(run).some((pid) => !strays.has(pid))) };
};

export const sweepLeftovers = async (pidDir: string): Promise<void> => {
  const names = await readdir(pidDir).catch(() => []);
  try {
    const runs = (
      await Promise.all(
        names
          .filter((name) => name.endsWith(".json"))
          .map(async (name) => {
            try {
              return JSON.parse(await readFile(join(pidDir, name), "utf8")) as Recorded;
            } catch {
              return undefined;
            }
          }),
      )
    ).flatMap((run) => (run !== undefined && (run.pid === undefined ? run.mark !== undefined : validPid(run.pid)) ? [run] : []));
    if (runs.length === 0) return;
    const rows = parseProcessTable(await processTable());
    const marked = await markedAmong(new Set(runs.flatMap((run) => run.mark ?? [])), rows);
    const found = await Promise.all(
      runs.map(async (run) => ({
        ...run,
        holding: run.mark === undefined ? [] : await holdersOf(markFileOf(pidDir, run.mark)),
        listeners: [...(await listenersOn(run.ports ?? [])).values()].flat(),
      })),
    );
    for (const { pid, started, mark, holding, listeners } of found) {
      const same = pid !== undefined && started !== undefined && isAlive(pid) && startTimeOf(pid) === started;
      const own = instanceProcesses(rows, {
        root: same ? pid : undefined,
        marked: new Set([...[...marked].flatMap(([each, value]) => (value === mark ? [each] : [])), ...holding]),
        listeners,
      });
      if (same) killGroup(pid);
      signalAll(rows.filter((row) => own.has(row.pid) && row.pid !== process.pid), "SIGKILL");
    }
  } finally {
    await Promise.all(names.map((name) => rm(join(pidDir, name), { force: true })));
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

export const heldByOther = async (port: number, tracked: Tracked, otherRoots: ReadonlyArray<number>): Promise<string | undefined> => {
  const root = tracked.child.pid;
  if (root === undefined) return undefined;
  const listeners = await listenerPids(port);
  if (listeners.length === 0) return undefined;
  const rows = parseProcessTable(await processTable());
  const marked = await markedBy(tracked.mark, tracked.markFile, rows, lineage(rows, listeners));
  return portHolder(rows, root, listeners, otherRoots, marked);
};
