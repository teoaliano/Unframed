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
}

export const parseProcessTable = (output: string): ProcessRow[] =>
  output.split(/\r?\n/).flatMap((line) => {
    const match = /^\s*(\d+)\s+(\d+)\s+(\d+)\s+(\d+)\s*$/.exec(line);
    return match === null ? [] : [{ pid: Number(match[1]), ppid: Number(match[2]), pgid: Number(match[3]), rssKb: Number(match[4]) }];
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

export interface ProcessDetail {
  readonly pid: number;
  readonly ageSeconds: number;
  readonly name: string;
}

const elapsedSeconds = (etime: string): number => {
  const [days, clock] = etime.includes("-") ? etime.split("-") : ["0", etime];
  return Number(days) * 86_400 + clock!.split(":").reduce((total, part) => total * 60 + Number(part), 0);
};

export const parseProcessDetails = (output: string): ProcessDetail[] =>
  output.split(/\r?\n/).flatMap((line) => {
    const match = /^\s*(\d+)\s+((?:\d+-)?(?:\d+:)?\d+:\d+)\s+(.+?)\s*$/.exec(line);
    return match === null ? [] : [{ pid: Number(match[1]), ageSeconds: elapsedSeconds(match[2]!), name: match[3]!.split("/").at(-1)! }];
  });

const PORT_FORWARDERS = ["com.docker.backend", "com.docker.vpnkit", "vpnkit-bridge", "docker-proxy", "rootlesskit", "gvproxy", "OrbStack Helper"];

const SHORTEST_CUT_NAME = 15;

const isPortForwarder = (name: string): boolean => PORT_FORWARDERS.some((forwarder) => forwarder === name || (name.length >= SHORTEST_CUT_NAME && forwarder.startsWith(name)));

export const portHolder = (
  rows: ReadonlyArray<ProcessRow>,
  root: number,
  listeners: ReadonlyArray<number>,
  details: ReadonlyArray<ProcessDetail>,
  otherRoots: ReadonlyArray<number> = [],
): string | undefined => {
  if (listeners.length === 0 || !rows.some((row) => row.pid === root)) return undefined;
  const members = processTree(rows, root);
  const others = new Set(otherRoots.filter((other) => other !== root).flatMap((other) => [...processTree(rows, other)]));
  const detail = (pid: number) => details.find((each) => each.pid === pid);
  const rootAge = detail(root)?.ageSeconds;
  const own = (pid: number) => {
    if (others.has(pid)) return false;
    if (members.has(pid)) return true;
    const listener = detail(pid);
    return listener !== undefined && (isPortForwarder(listener.name) || (rootAge !== undefined && listener.ageSeconds <= rootAge));
  };
  if (listeners.some(own)) return undefined;
  return detail(listeners[0]!)?.name ?? `process ${listeners[0]}`;
};

const NOT_SOURCE = new Set([".git", "node_modules", ".next", ".turbo", ".svelte-kit", ".vite", ".nuxt", ".output", ".astro", ".vercel", ".cache", ".parcel-cache", "dist", "build", "coverage"]);

export const countsAsChange = (path: string): boolean => {
  const parts = path.split(/[\\/]/).filter((part) => part !== "");
  if (parts[0] === ".unframed" && parts[1] !== "mocks") return false;
  return parts.length > 0 && !parts.some((part) => NOT_SOURCE.has(part));
};
