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
  readonly ageSeconds: number;
  readonly name: string;
}

const elapsedSeconds = (etime: string): number => {
  const [days, clock] = etime.includes("-") ? etime.split("-") : ["0", etime];
  return Number(days) * 86_400 + clock!.split(":").reduce((total, part) => total * 60 + Number(part), 0);
};

const PORT_FORWARDERS = ["com.docker.backend", "com.docker.vpnkit", "vpnkit-bridge", "docker-proxy", "rootlesskit", "gvproxy", "OrbStack Helper"];

const runsProgram = (command: string, program: string): boolean => {
  if (command === program || command.startsWith(`${program} `)) return true;
  const inside = command.indexOf(`/${program} `);
  const at = inside >= 0 ? inside : command.endsWith(`/${program}`) ? command.length - program.length - 1 : -1;
  return at >= 0 && command.startsWith("/") && !command.slice(0, at).replace(/\/[^/]*\.app\//g, "/").includes(" ");
};

const programName = (command: string): string =>
  PORT_FORWARDERS.find((forwarder) => runsProgram(command, forwarder)) ??
  /\/([^/]+)\.app\/Contents\/MacOS\//.exec(command)?.[1] ??
  command.split(" ")[0]!.split("/").at(-1)!;

export const parseProcessTable = (output: string): ProcessRow[] =>
  output.split(/\r?\n/).flatMap((line) => {
    const match = /^\s*(\d+)\s+(\d+)\s+(\d+)\s+(\d+)\s+((?:\d+-)?(?:\d+:)?\d+:\d+)\s+(.+?)\s*$/.exec(line);
    return match === null
      ? []
      : [{ pid: Number(match[1]), ppid: Number(match[2]), pgid: Number(match[3]), rssKb: Number(match[4]), ageSeconds: elapsedSeconds(match[5]!), name: programName(match[6]!) }];
  });

const processTree = (rows: ReadonlyArray<ProcessRow>, root: number): ReadonlySet<number> => {
  const members = new Set(rows.filter((row) => row.pid === root || row.pgid === root).map((row) => row.pid));
  for (let grew = true; grew; ) {
    grew = false;
    for (const row of rows) {
      if (!members.has(row.pid) && members.has(row.ppid)) {
        members.add(row.pid);
        grew = true;
      }
    }
  }
  return members;
};

export const processTreeRss = (rows: ReadonlyArray<ProcessRow>, root: number): number => {
  const members = processTree(rows, root);
  return rows.reduce((sum, row) => (members.has(row.pid) ? sum + row.rssKb * 1024 : sum), 0);
};

const listenerOwnership = (rows: ReadonlyArray<ProcessRow>, root: number, otherRoots: ReadonlyArray<number>) => {
  const self = rows.find((row) => row.pid === root);
  if (self === undefined) return undefined;
  const members = processTree(rows, root);
  const others = new Set(otherRoots.flatMap((other) => [...processTree(rows, other)]));
  const row = (pid: number) => rows.find((each) => each.pid === pid);
  const own = (pid: number) => {
    if (others.has(pid)) return false;
    if (members.has(pid)) return true;
    const listener = row(pid);
    return listener !== undefined && (PORT_FORWARDERS.includes(listener.name) || listener.ageSeconds <= self.ageSeconds);
  };
  return { row, own, others, self };
};

export const portHolder = (
  rows: ReadonlyArray<ProcessRow>,
  root: number,
  listeners: ReadonlyArray<number>,
  otherRoots: ReadonlyArray<number> = [],
): string | undefined => {
  const ownership = listenerOwnership(rows, root, otherRoots);
  if (listeners.length === 0 || ownership === undefined) return undefined;
  if (listeners.some(ownership.own)) return undefined;
  return ownership.row(listeners[0]!)?.name ?? `process ${listeners[0]}`;
};

export interface SeparateListener {
  readonly pid: number;
  readonly pgid: number | undefined;
}

export const separateListeners = (
  rows: ReadonlyArray<ProcessRow>,
  root: number,
  listeners: ReadonlyArray<number>,
  otherRoots: ReadonlyArray<number> = [],
  keep: ReadonlyArray<number> = [],
): SeparateListener[] => {
  const ownership = listenerOwnership(rows, root, otherRoots);
  if (ownership === undefined) return [];
  const kept = new Set(keep.flatMap((pid) => ownership.row(pid)?.pgid ?? []));
  const groupIsOwn = (pgid: number) =>
    rows.filter((row) => row.pgid === pgid).every((row) => row.ageSeconds <= ownership.self.ageSeconds && !ownership.others.has(row.pid) && !PORT_FORWARDERS.includes(row.name));
  return listeners.flatMap((pid) => {
    const listener = ownership.row(pid);
    const separate = listener !== undefined && ownership.own(pid) && listener.pgid !== root && listener.pgid > 1 && !kept.has(listener.pgid) && !PORT_FORWARDERS.includes(listener.name);
    return separate ? [{ pid, pgid: groupIsOwn(listener.pgid) ? listener.pgid : undefined }] : [];
  });
};

const NOT_SOURCE = new Set([".git", "node_modules", ".next", ".turbo", ".svelte-kit", ".vite", ".nuxt", ".output", ".astro", ".vercel", ".cache", ".parcel-cache", "dist", "build", "coverage"]);

export const countsAsChange = (path: string): boolean => {
  const parts = path.split(/[\\/]/).filter((part) => part !== "");
  if (parts[0] === ".unframed" && parts[1] !== "mocks") return false;
  return parts.length > 0 && !parts.some((part) => NOT_SOURCE.has(part));
};
