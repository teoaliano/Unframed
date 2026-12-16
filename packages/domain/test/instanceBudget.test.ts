import { describe, expect, it } from "vitest";
import { INSTANCE_IDLE_MS, countsAsChange, evictionsOverBudget, idleToStop, instanceMemoryBudget, parseProcessDetails, parseProcessTable, portHolder, processTreeRss } from "../src/index.ts";

const GB = 1024 ** 3;

describe("the memory budget", () => {
  it("is a quarter of the machine's memory", () => {
    expect(instanceMemoryBudget(16 * GB)).toBe(4 * GB);
    expect(instanceMemoryBudget(36 * GB)).toBe(9 * GB);
  });

  const running = (id: string, rss: number, lastDemandedAt: number, demanded = false) => ({ id, rss, lastDemandedAt, demanded });

  it("stops nothing while the sum fits", () => {
    expect(evictionsOverBudget([running("a", 1 * GB, 10), running("b", 2 * GB, 20)], 3 * GB)).toEqual([]);
  });

  it("stops the least recently demanded until the rest fits", () => {
    const instances = [running("a", 1 * GB, 30), running("b", 1 * GB, 10), running("c", 1 * GB, 20), running("d", 1 * GB, 40)];
    expect(evictionsOverBudget(instances, 3 * GB)).toEqual(["b"]);
    expect(evictionsOverBudget(instances, 2.5 * GB)).toEqual(["b", "c"]);
  });

  it("stops Instances nobody wants before demanded ones, however recent", () => {
    const instances = [running("seen", 1 * GB, 5, true), running("old", 1 * GB, 50), running("older", 1 * GB, 40)];
    expect(evictionsOverBudget(instances, 1.5 * GB)).toEqual(["older", "old"]);
  });

  it("stops demanded ones too when that is not enough, but always keeps the most recently demanded", () => {
    const instances = [running("a", 2 * GB, 10, true), running("b", 2 * GB, 20, true), running("c", 2 * GB, 30, true)];
    expect(evictionsOverBudget(instances, 3 * GB)).toEqual(["a", "b"]);
    expect(evictionsOverBudget([running("only", 8 * GB, 1, true)], 1 * GB)).toEqual([]);
  });
});

describe("idle stop", () => {
  const now = 1_000_000_000;

  it("waits ten minutes after the last demand and the last file change", () => {
    expect(INSTANCE_IDLE_MS).toBe(30 * 60 * 1000);
    expect(idleToStop({ demanded: false, lastDemandedAt: now - INSTANCE_IDLE_MS, lastChangeAt: now - INSTANCE_IDLE_MS - 1, now, idleMs: INSTANCE_IDLE_MS })).toBe(true);
    expect(idleToStop({ demanded: false, lastDemandedAt: now - INSTANCE_IDLE_MS + 1, lastChangeAt: 0, now, idleMs: INSTANCE_IDLE_MS })).toBe(false);
    expect(idleToStop({ demanded: false, lastDemandedAt: 0, lastChangeAt: now - 1000, now, idleMs: INSTANCE_IDLE_MS })).toBe(false);
  });

  it.each([
    ["src/App.tsx", true],
    [".env.local", true],
    ["node_modules/.vite/deps/react.js", false],
    [".next/cache/webpack/x.pack", false],
    ["packages/web/node_modules/x.js", false],
    [".git/index", false],
    ["apps/site/dist/index.html", false],
    [".unframed/engine/preferences.json", false],
    [".unframed/analysis/code-map.json", false],
    [".unframed", false],
    [".unframed/mocks/items.mock.js", true],
    [".unframed/mocks/modules/src/rpc/client.js", true],
    ["", false],
  ])("counts a change to %j as a file change: %j", (path, counts) => {
    expect(countsAsChange(path)).toBe(counts);
  });

  it("never stops a demanded Instance", () => {
    expect(idleToStop({ demanded: true, lastDemandedAt: 0, lastChangeAt: 0, now, idleMs: INSTANCE_IDLE_MS })).toBe(false);
  });
});

describe("process tree memory", () => {
  const table = parseProcessTable(["  PID  PPID  PGID   RSS", "  100     1   100  1000", "  101   100   100  2000", "  102   101   102   500", "  103     1   100   250", "  200     1   200  9999", "garbage"].join("\n"));

  it("parses ps output, skipping lines that are not rows", () => {
    expect(table).toHaveLength(5);
    expect(table[0]).toEqual({ pid: 100, ppid: 1, pgid: 100, rssKb: 1000 });
  });

  it("sums the RSS of the process, its descendants and its process group, in bytes", () => {
    expect(processTreeRss(table, 100)).toBe((1000 + 2000 + 500 + 250) * 1024);
    expect(processTreeRss(table, 200)).toBe(9999 * 1024);
    expect(processTreeRss(table, 999)).toBe(0);
  });

  it("names the program holding a port only when no listener is the dev server's own, and never when nothing is listed or the server is not in the table", () => {
    const details = parseProcessDetails(["  100    00:05 /bin/sh", "  200 1-02:03:04 /usr/local/bin/node", "  300    00:02 /usr/local/bin/node"].join("\n"));
    expect(portHolder(table, 100, [102], details)).toBeUndefined();
    expect(portHolder(table, 100, [103], details)).toBeUndefined();
    expect(portHolder(table, 100, [200, 101], details)).toBeUndefined();
    expect(portHolder(table, 100, [200], details)).toBe("node");
    expect(portHolder(table, 100, [], details)).toBeUndefined();
    expect(portHolder(table, 999, [200], details)).toBeUndefined();
    expect(portHolder([], 100, [200], details)).toBeUndefined();
    expect(portHolder(table, 100, [201], details)).toBe("process 201");
  });

  it("takes a listener that started with or after the run command, as a daemon the command launched, for the command's own", () => {
    const rows = [...table, { pid: 300, ppid: 1, pgid: 300, rssKb: 10 }];
    expect(portHolder(rows, 100, [300], parseProcessDetails("  100    00:05 /bin/sh\n  300    00:02 /usr/local/bin/node"))).toBeUndefined();
    expect(portHolder(rows, 100, [300], parseProcessDetails("  100    00:05 /bin/sh\n  300    00:05 /usr/local/bin/node"))).toBeUndefined();
    expect(portHolder(rows, 100, [300], parseProcessDetails("  100    00:05 /bin/sh\n  300    00:06 /usr/local/bin/node"))).toBe("node");
  });

  it("names a listener inside another Instance's run command as the holder, however young it is", () => {
    const rows = [...table, { pid: 400, ppid: 1, pgid: 400, rssKb: 10 }, { pid: 401, ppid: 400, pgid: 400, rssKb: 10 }];
    const details = parseProcessDetails("  100    00:05 /bin/sh\n  400    00:03 /bin/sh\n  401    00:02 /usr/local/bin/node");
    expect(portHolder(rows, 100, [401], details)).toBeUndefined();
    expect(portHolder(rows, 100, [401], details, [400])).toBe("node");
    expect(portHolder(rows, 100, [102], details, [400])).toBeUndefined();
  });

  it("takes a container runtime's port forwarder for the run command's own, whenever it started, even with its name cut short", () => {
    const rows = [...table, { pid: 300, ppid: 1, pgid: 300, rssKb: 10 }];
    for (const name of ["/Applications/Docker.app/Contents/MacOS/com.docker.backend", "com.docker.backe", "docker-proxy", "rootlesskit", "gvproxy"]) {
      expect(portHolder(rows, 100, [300], parseProcessDetails(`  100    00:05 /bin/sh\n  300 3-00:00:00 ${name}`))).toBeUndefined();
    }
    expect(portHolder(rows, 100, [300], parseProcessDetails("  100    00:05 /bin/sh\n  300 3-00:00:00 docker"))).toBe("docker");
  });

  it("reads each process's age from ps, in its day, hour, minute and second forms, with spaces in the command", () => {
    expect(parseProcessDetails(["  7   1-02:03:04 /Applications/My App.app/Contents/MacOS/My App", "  8    02:03:04 sh", "9 00:04 node", "garbage"].join("\n"))).toEqual([
      { pid: 7, ageSeconds: 93784, name: "My App" },
      { pid: 8, ageSeconds: 7384, name: "sh" },
      { pid: 9, ageSeconds: 4, name: "node" },
    ]);
  });
});
