export const INSTANCE_IDLE_MS = 30 * 60 * 1000;
const BUDGET_SHARE = 0.25;

export const instanceMemoryBudget = (totalMemoryBytes: number): number => Math.floor(totalMemoryBytes * BUDGET_SHARE);

export interface RunningInstance {
  readonly id: string;
  readonly rss: number;
  readonly lastDemandedAt: number;
  readonly demanded: boolean;
}

export const evictionsOverBudget = (running: ReadonlyArray<RunningInstance>, budget: number): string[] => {
  let total = running.reduce((sum, instance) => sum + instance.rss, 0);
  if (total <= budget) return [];
  const byRecency = (a: RunningInstance, b: RunningInstance) => a.lastDemandedAt - b.lastDemandedAt;
  const idle = running.filter((instance) => !instance.demanded).sort(byRecency);
  const demanded = running.filter((instance) => instance.demanded).sort(byRecency).slice(0, -1);
  const stopped: string[] = [];
  for (const instance of [...idle, ...demanded]) {
    if (total <= budget) break;
    stopped.push(instance.id);
    total -= instance.rss;
  }
  return stopped;
};

export const idleToStop = (input: {
  readonly demanded: boolean;
  readonly lastDemandedAt: number;
  readonly lastChangeAt: number;
  readonly now: number;
  readonly idleMs: number;
}): boolean => !input.demanded && input.now - Math.max(input.lastDemandedAt, input.lastChangeAt) >= input.idleMs;

export interface ProcessRow {
  readonly pid: number;
  readonly ppid: number;
  readonly pgid: number;
  readonly rssKb: number;
  readonly terminal: boolean;
  readonly name: string;
}

const PORT_FORWARDERS = ["com.docker.backend", "com.docker.vpnkit", "vpnkit-bridge", "docker-proxy", "rootlesskit", "gvproxy", "OrbStack Helper"];

const SHARED_PROGRAMS = new Set([
  "tmux",
  "screen",
  "zellij",
  "gpg-agent",
  "ssh-agent",
  "code",
  "emacs",
  "vim",
  "nvim",
]);

const runsProgram = (command: string, program: string): boolean => {
  if (command === program || command.startsWith(`${program} `)) return true;
  const inside = command.indexOf(`/${program} `);
  const at = inside >= 0 ? inside : command.endsWith(`/${program}`) ? command.length - program.length - 1 : -1;
  return at >= 0 && command.startsWith("/") && !command.slice(0, at).replace(/\/[^/]*\.app\//g, "/").includes(" ");
};

const programName = (command: string): string =>
  PORT_FORWARDERS.find((forwarder) => runsProgram(command, forwarder)) ??
  /\/([^/]+)\.app\/Contents\/MacOS\//.exec(command)?.[1] ??
  command.split(" ")[0]!.split("/").at(-1)!.replace(/^-/, "");

export const parseProcessTable = (output: string): ProcessRow[] =>
  output.split(/\r?\n/).flatMap((line) => {
    const match = /^\s*(\d+)\s+(\d+)\s+(\d+)\s+(\d+)\s+(\S+)\s+(.+?)\s*$/.exec(line);
    return match === null
      ? []
      : [{ pid: Number(match[1]), ppid: Number(match[2]), pgid: Number(match[3]), rssKb: Number(match[4]), terminal: !/^(\?+|-)$/.test(match[5]!), name: programName(match[6]!) }];
  });

const reach = (rows: ReadonlyArray<ProcessRow>, seed: (row: ProcessRow) => boolean, admits: (row: ProcessRow) => boolean = () => true): Set<number> => {
  const members = new Set(rows.filter((row) => seed(row) && admits(row)).map((row) => row.pid));
  for (let grew = true; grew; ) {
    grew = false;
    for (const row of rows) {
      if (!members.has(row.pid) && members.has(row.ppid) && admits(row)) {
        members.add(row.pid);
        grew = true;
      }
    }
  }
  return members;
};

const processTree = (rows: ReadonlyArray<ProcessRow>, root: number): Set<number> => reach(rows, (row) => row.pid === root || row.pgid === root);

export const processTreeRss = (rows: ReadonlyArray<ProcessRow>, root: number): number => {
  const members = processTree(rows, root);
  return rows.reduce((sum, row) => (members.has(row.pid) ? sum + row.rssKb * 1024 : sum), 0);
};

export interface RunEvidence {
  readonly root: number | undefined;
  readonly marked: ReadonlySet<number>;
  readonly listeners: ReadonlyArray<number>;
  readonly otherRoots?: ReadonlyArray<number>;
}

const othersOf = (rows: ReadonlyArray<ProcessRow>, otherRoots: ReadonlyArray<number> = []): Set<number> => new Set(otherRoots.flatMap((other) => [...processTree(rows, other)]));

const lineage = (rows: ReadonlyArray<ProcessRow>, root: number | undefined, marked: ReadonlySet<number>, otherRoots?: ReadonlyArray<number>): Set<number> => {
  const members = reach(rows, (row) => row.pid === root || row.pgid === root || marked.has(row.pid));
  for (const pid of othersOf(rows, otherRoots)) members.delete(pid);
  return members;
};

export const instanceProcesses = (rows: ReadonlyArray<ProcessRow>, evidence: RunEvidence): ReadonlySet<number> => {
  const { root, marked } = evidence;
  const spared = (row: ProcessRow) => row.pgid !== root && (row.terminal || SHARED_PROGRAMS.has(row.name));
  const listening = new Set(evidence.listeners);
  const byPid = new Map(rows.map((row) => [row.pid, row]));
  const underSpared = (row: ProcessRow): boolean => {
    const seen = new Set<number>();
    for (let parent = byPid.get(row.ppid); parent !== undefined && parent.pid > 1 && parent.pgid !== root && !seen.has(parent.pid); parent = byPid.get(parent.ppid)) {
      if (spared(parent)) return true;
      seen.add(parent.pid);
    }
    return false;
  };
  const members = reach(rows, (row) => row.pid === root || row.pgid === root, (row) => !spared(row));
  for (const pid of reach(rows, (row) => listening.has(row.pid) && marked.has(row.pid) && !underSpared(row), (row) => marked.has(row.pid) && !spared(row))) members.add(pid);
  for (const pid of othersOf(rows, evidence.otherRoots)) members.delete(pid);
  return members;
};

export const leftListening = (rows: ReadonlyArray<ProcessRow>, evidence: RunEvidence): string | undefined => {
  const own = instanceProcesses(rows, evidence);
  const ours = lineage(rows, evidence.root, evidence.marked, evidence.otherRoots);
  const left = evidence.listeners.find((pid) => ours.has(pid) && !own.has(pid));
  return left === undefined ? undefined : rows.find((row) => row.pid === left)!.name;
};

export const portHolder = (
  rows: ReadonlyArray<ProcessRow>,
  root: number,
  listeners: ReadonlyArray<number>,
  otherRoots: ReadonlyArray<number> = [],
  marked: ReadonlySet<number> = new Set(),
): string | undefined => {
  if (listeners.length === 0 || !rows.some((row) => row.pid === root)) return undefined;
  const own = lineage(rows, root, marked, otherRoots);
  const others = othersOf(rows, otherRoots);
  const row = (pid: number) => rows.find((each) => each.pid === pid);
  const owned = (pid: number) => own.has(pid) || (!others.has(pid) && PORT_FORWARDERS.includes(row(pid)?.name ?? ""));
  if (listeners.some(owned)) return undefined;
  return row(listeners[0]!)?.name ?? `process ${listeners[0]}`;
};

export interface Restarter {
  readonly supervisor: string;
  readonly app: string;
}

export const restartedBy = (rows: ReadonlyArray<ProcessRow>, stopped: ReadonlyArray<ProcessRow>, marked: ReadonlySet<number>): Restarter | undefined => {
  const gone = new Set(stopped.map((row) => row.pid));
  const parents = new Set(stopped.flatMap((row) => (row.ppid > 1 && !gone.has(row.ppid) ? [row.ppid] : [])));
  for (const row of rows) {
    if (gone.has(row.pid) || !marked.has(row.pid) || !parents.has(row.ppid)) continue;
    const parent = rows.find((each) => each.pid === row.ppid);
    if (parent !== undefined) return { supervisor: parent.name, app: row.name };
  }
  return undefined;
};

const NOT_SOURCE = new Set([".git", "node_modules", ".next", ".turbo", ".svelte-kit", ".vite", ".nuxt", ".output", ".astro", ".vercel", ".cache", ".parcel-cache", "dist", "build", "coverage"]);

export const countsAsChange = (path: string): boolean => {
  const parts = path.split(/[\\/]/).filter((part) => part !== "");
  if (parts[0] === ".unframed" && parts[1] !== "mocks") return false;
  return parts.length > 0 && !parts.some((part) => NOT_SOURCE.has(part));
};
