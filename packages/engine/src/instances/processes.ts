import { execFile, execFileSync, spawn, type ChildProcess, type SpawnOptions } from "node:child_process";
import { mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import net from "node:net";
import { join } from "node:path";
import { parseProcessTable, portHolder, separateListeners } from "@unframed/domain";
import { isAlive, killGroup, spawnReaper, type Reaper } from "../lifeline.ts";
import { atLowPriority } from "../lowPriority.ts";

const unix = process.platform !== "win32";
const REAPER_GRACE_MS = 2_000;
const EXIT_FLUSH_MS = 200;
const PROBE_TIMEOUT_MS = 300;
const LOOPBACK_HOSTS = ["127.0.0.1", "::1"] as const;
const LOOKUP_TIMEOUT_MS = 5_000;
const DAEMON_POLL_MS = 100;

export interface Daemon {
  readonly pid: number;
  readonly pgid?: number | undefined;
  readonly started: string;
}

export interface Tracked {
  readonly child: ChildProcess;
  readonly exited: Promise<number | null>;
  readonly hasExited: () => boolean;
  readonly adopt: (daemons: ReadonlyArray<Daemon>) => void;
  readonly release: () => ReadonlyArray<Daemon>;
}

const startTimeOf = (pid: number): string | undefined => {
  if (!unix) return undefined;
  try {
    return execFileSync("ps", ["-o", "lstart=", "-p", String(pid)], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim() || undefined;
  } catch {
    return undefined;
  }
};

const sameDaemon = (daemon: Daemon): boolean => startTimeOf(daemon.pid) === daemon.started;

const signalDaemon = (daemon: Daemon, signal: NodeJS.Signals): void => {
  for (const target of daemon.pgid === undefined ? [daemon.pid] : [-daemon.pgid, daemon.pid]) {
    try {
      process.kill(target, signal);
      return;
    } catch {
      continue;
    }
  }
};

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
  const options = { cwd: input.cwd, env: input.env, detached: unix, stdio: ["ignore", "pipe", "pipe"] } satisfies SpawnOptions;
  const shell = atLowPriority("/bin/sh", ["-c", input.command]);
  const child = unix ? spawn(shell.file, shell.args, options) : spawn(input.command, { ...options, shell: true });
  let reaper: Reaper | undefined;
  const pid = child.pid;
  let daemons: ReadonlyArray<Daemon> = [];
  let started: string | undefined;
  const record = () => {
    if (pid === undefined || started === undefined) return;
    try {
      mkdirSync(join(input.pidFile, ".."), { recursive: true });
      writeFileSync(input.pidFile, JSON.stringify({ pid, started, daemons }));
    } catch {
      rmSync(input.pidFile, { force: true });
    }
  };
  if (pid !== undefined) {
    reaper = spawnReaper({ kill: [pid], graceMs: REAPER_GRACE_MS });
    started = startTimeOf(pid);
    record();
  }
  child.stdout?.setEncoding("utf8").on("data", input.onOutput);
  child.stderr?.setEncoding("utf8").on("data", input.onOutput);
  let done = false;
  const exited = new Promise<number | null>((resolve) => {
    let code: number | null = null;
    const finish = () => {
      if (done) return;
      done = true;
      if (unix && pid !== undefined) killGroup(pid);
      for (const daemon of daemons) if (sameDaemon(daemon)) signalDaemon(daemon, "SIGKILL");
      daemons = [];
      rmSync(input.pidFile, { force: true });
      reaper?.dismiss();
      resolve(code);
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
  const adopt = (found: ReadonlyArray<Daemon>) => {
    if (done) {
      for (const daemon of found) if (sameDaemon(daemon)) signalDaemon(daemon, "SIGKILL");
      return;
    }
    daemons = found;
    record();
  };
  const release = () => {
    const held = daemons;
    daemons = [];
    return held;
  };
  return { child, exited, hasExited: () => done, adopt, release };
};

const daemonsGone = async (daemons: ReadonlyArray<Daemon>, until: Promise<"late">): Promise<void> => {
  let late = false;
  void until.then(() => (late = true));
  while (!late && daemons.some((daemon) => isAlive(daemon.pid))) await new Promise((resolve) => setTimeout(resolve, DAEMON_POLL_MS));
};

export const stopTracked = async (tracked: Tracked, graceMs: number): Promise<void> => {
  if (tracked.hasExited()) return;
  const daemons = tracked.release().filter(sameDaemon);
  signalGroup(tracked.child, "SIGTERM");
  for (const daemon of daemons) signalDaemon(daemon, "SIGTERM");
  let timer: NodeJS.Timeout | undefined;
  const late = new Promise<"late">((resolve) => (timer = setTimeout(() => resolve("late"), graceMs)));
  const outcome = await Promise.race([Promise.all([tracked.exited, daemonsGone(daemons, late)]), late]);
  clearTimeout(timer);
  if (outcome === "late") {
    signalGroup(tracked.child, "SIGKILL");
    for (const daemon of daemons) if (sameDaemon(daemon)) signalDaemon(daemon, "SIGKILL");
  }
  await tracked.exited;
};

export const sweepLeftovers = (pidDir: string): void => {
  let names: string[];
  try {
    names = readdirSync(pidDir);
  } catch {
    return;
  }
  for (const name of names) {
    const path = join(pidDir, name);
    try {
      const { pid, started, daemons = [] } = JSON.parse(readFileSync(path, "utf8")) as { pid: number; started: string; daemons?: Daemon[] };
      if (Number.isInteger(pid) && pid > 1 && isAlive(pid) && startTimeOf(pid) === started) killGroup(pid);
      for (const daemon of daemons) if ((daemon.pgid === undefined || (Number.isInteger(daemon.pgid) && daemon.pgid > 1)) && Number.isInteger(daemon.pid) && daemon.pid > 1 && isAlive(daemon.pid) && sameDaemon(daemon)) signalDaemon(daemon, "SIGKILL");
    } catch {
      continue;
    } finally {
      rmSync(path, { force: true });
    }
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

const output = (file: string, args: ReadonlyArray<string>): Promise<string> =>
  new Promise((resolve) => {
    if (!unix) return resolve("");
    execFile(file, args, { maxBuffer: 16 * 1024 * 1024, timeout: LOOKUP_TIMEOUT_MS }, (error, stdout) => resolve(error === null || (error.code === 1 && error.killed !== true) ? stdout : ""));
  });

export const processTable = (): Promise<string> => output("ps", ["-A", "-ww", "-o", "pid=,ppid=,pgid=,rss=,etime=,args="]);

const listenerPids = async (port: number): Promise<number[]> =>
  (await output("lsof", ["-nP", "-t", `-iTCP:${port}`, "-sTCP:LISTEN"])).split(/\s+/).filter((pid) => /^\d+$/.test(pid)).map(Number);

export const separateDaemons = async (port: number, tracked: Tracked, otherRoots: ReadonlyArray<number>): Promise<Daemon[]> => {
  const root = tracked.child.pid;
  if (root === undefined) return [];
  const listeners = await listenerPids(port);
  if (listeners.length === 0) return [];
  return separateListeners(parseProcessTable(await processTable()), root, listeners, otherRoots, [process.pid]).flatMap((row) => {
    const started = startTimeOf(row.pid);
    return started === undefined ? [] : [{ pid: row.pid, pgid: row.pgid, started }];
  });
};

export const heldByOther = async (port: number, tracked: Tracked, otherRoots: ReadonlyArray<number>): Promise<string | undefined> => {
  const root = tracked.child.pid;
  if (root === undefined) return undefined;
  const listeners = await listenerPids(port);
  if (listeners.length === 0) return undefined;
  return portHolder(parseProcessTable(await processTable()), root, listeners, otherRoots);
};
