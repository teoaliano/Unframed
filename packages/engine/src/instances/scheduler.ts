import { execFile } from "node:child_process";
import type { InstanceState } from "@unframed/contracts";
import { evictionsOverBudget, idleToStop, parseProcessTable, processTreeRss, stoppedForBudget, stoppedWhenIdle } from "@unframed/domain";
import { activity } from "../activity.ts";

export interface ScheduledInstance {
  readonly project: string;
  readonly stored: { readonly id: string };
  readonly state: InstanceState;
  readonly process: { readonly child: { readonly pid?: number | undefined } } | undefined;
  demandOrder: number;
  lastDemandedAt: number;
  lastChangeAt: number;
  rss: number;
  suppressed: boolean;
  retry: boolean;
}

export interface SchedulerDeps<L extends ScheduledInstance, C> {
  readonly lives: ReadonlyMap<string, L>;
  readonly keyOf: (project: string, id: string) => string;
  readonly contextOf: (slug: string) => Promise<C | undefined>;
  readonly singlePort: (context: C) => boolean;
  readonly start: (context: C, live: L) => Promise<{ readonly message: string } | undefined>;
  readonly fail: (live: L, error: string) => void;
  readonly stop: (live: L, reason: "budget" | "idle", note: string) => Promise<void>;
  readonly recordUse: (slug: string, ids: ReadonlyArray<string>, at: number) => void;
  readonly idleMs: number;
  readonly sampleMs: number;
  readonly budget: number;
}

const processTable = (): Promise<string> =>
  new Promise((resolve) => {
    if (process.platform === "win32") return resolve("");
    execFile("ps", ["-A", "-o", "pid=,ppid=,pgid=,rss="], { maxBuffer: 16 * 1024 * 1024 }, (error, stdout) => resolve(error === null ? stdout : ""));
  });

const isRemoved = (live: ScheduledInstance): boolean => live.state === "removed";

export const instanceScheduler = <L extends ScheduledInstance, C>(deps: SchedulerDeps<L, C>) => {
  const { lives, keyOf } = deps;
  const demands = new Map<string, Map<string, ReadonlySet<string>>>();
  let demandCounter = 0;
  let scheduled: Promise<void> = Promise.resolve();

  const demandedIn = (slug: string): Set<string> => new Set([...(demands.get(slug)?.values() ?? [])].flatMap((ids) => [...ids]));

  const isDemanded = (live: L) => demandedIn(live.project).has(live.stored.id);

  const schedule = (run: () => Promise<void>): Promise<void> => {
    scheduled = scheduled.then(run).catch(() => undefined);
    return scheduled;
  };

  const running = () => [...lives.values()].filter((live) => live.state === "live" && live.process?.child.pid !== undefined);

  const measure = async () => {
    const live = running();
    if (live.length === 0) return;
    const rows = parseProcessTable(await processTable());
    for (const instance of live) instance.rss = processTreeRss(rows, instance.process!.child.pid!);
  };

  const enforceBudget = async () => {
    await measure();
    const live = running();
    const byKey = new Map(live.map((instance) => [keyOf(instance.project, instance.stored.id), instance]));
    const evicted = evictionsOverBudget(
      live.map((instance) => ({ id: keyOf(instance.project, instance.stored.id), rss: instance.rss, lastDemandedAt: instance.demandOrder, demanded: isDemanded(instance) })),
      deps.budget,
    );
    for (const key of evicted) {
      const instance = byKey.get(key)!;
      if (isDemanded(instance)) instance.suppressed = true;
      await deps.stop(instance, "budget", stoppedForBudget);
    }
  };

  const stopIdle = async () => {
    const now = Date.now();
    for (const instance of running()) {
      if (idleToStop({ demanded: isDemanded(instance), lastDemandedAt: instance.lastDemandedAt, lastChangeAt: instance.lastChangeAt, now, idleMs: deps.idleMs })) {
        await deps.stop(instance, "idle", stoppedWhenIdle);
      }
    }
  };

  const reconcile = async () => {
    const pending: Array<{ readonly context: C; readonly live: L }> = [];
    for (const slug of demands.keys()) {
      const wanted = demandedIn(slug);
      if (wanted.size === 0) continue;
      const context = await deps.contextOf(slug);
      if (context === undefined) continue;
      const candidates = [...wanted]
        .flatMap((id) => {
          const live = lives.get(keyOf(slug, id));
          return live === undefined || isRemoved(live) || live.suppressed ? [] : [live];
        })
        .sort((a, b) => b.demandOrder - a.demandOrder);
      for (const live of deps.singlePort(context) ? candidates.slice(0, 1) : candidates) {
        if (live.state === "stopped" || (live.state === "failed" && live.retry)) pending.push({ context, live });
      }
    }
    pending.sort((a, b) => b.live.demandOrder - a.live.demandOrder);
    for (const { context, live } of pending) {
      live.retry = false;
      if (!isDemanded(live) || live.suppressed || (live.state !== "stopped" && live.state !== "failed")) continue;
      const refused = await deps.start(context, live).catch(() => undefined);
      if (refused !== undefined && !isRemoved(live)) deps.fail(live, refused.message);
      await enforceBudget();
    }
  };

  const kick = () => void schedule(reconcile);

  const clientKey = (connection: string | undefined, client: string) => (connection === undefined ? client : `${connection}\n${client}`);

  const setDemand = (slug: string, key: string, ids: ReadonlyArray<string>) => {
    const before = demandedIn(slug);
    const clients = demands.get(slug) ?? new Map<string, ReadonlySet<string>>();
    const held = clients.get(key) ?? new Set<string>();
    const wanted = [...new Set(ids)].filter((id) => lives.has(keyOf(slug, id)));
    const fresh = new Set(wanted.filter((id) => !held.has(id)));
    if (wanted.length === 0) clients.delete(key);
    else clients.set(key, new Set(wanted));
    if (clients.size === 0) demands.delete(slug);
    else demands.set(slug, clients);
    return { before, wanted, fresh };
  };

  const settleDemand = (slug: string, before: ReadonlySet<string>, wanted: ReadonlyArray<string>, fresh: ReadonlySet<string>) => {
    const after = demandedIn(slug);
    const now = Date.now();
    deps.recordUse(slug, [...new Set([...before, ...after])].filter((id) => before.has(id) !== after.has(id)), now);
    for (const id of before) {
      if (after.has(id)) continue;
      const live = lives.get(keyOf(slug, id))!;
      live.demandOrder = ++demandCounter;
      live.lastDemandedAt = now;
    }
    for (const id of [...wanted].reverse()) {
      if (before.has(id) && !fresh.has(id)) continue;
      const live = lives.get(keyOf(slug, id))!;
      live.demandOrder = ++demandCounter;
      live.suppressed = false;
      live.retry = true;
    }
    for (const id of after) lives.get(keyOf(slug, id))!.lastDemandedAt = now;
    const added = [...after].filter((id) => !before.has(id));
    const removed = [...before].filter((id) => !after.has(id));
    if (added.length > 0 || removed.length > 0) activity("instance.demand", { project: slug, added, removed, demanded: [...after] });
    kick();
    return after;
  };

  const demand = (slug: string, client: string, ids: ReadonlyArray<string>, connection?: string): ReadonlySet<string> => {
    const { before, wanted, fresh } = setDemand(slug, clientKey(connection, client), ids);
    return settleDemand(slug, before, wanted, fresh);
  };

  const release = (connection: string): void => {
    for (const [slug, clients] of [...demands]) {
      const keys = [...clients.keys()].filter((key) => key.startsWith(`${connection}\n`));
      if (keys.length === 0) continue;
      const before = demandedIn(slug);
      for (const key of keys) clients.delete(key);
      if (clients.size === 0) demands.delete(slug);
      settleDemand(slug, before, [], new Set());
    }
  };

  const ticker = setInterval(() => {
    void schedule(async () => {
      await enforceBudget();
      await stopIdle();
    });
  }, deps.sampleMs);
  ticker.unref();

  return { demand, release, kick, isDemanded, running, close: () => clearInterval(ticker) };
};
