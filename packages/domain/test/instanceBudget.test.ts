import { describe, expect, it } from "vitest";
import { INSTANCE_IDLE_MS, countsAsChange, evictionsOverBudget, idleToStop, instanceMemoryBudget, instanceProcesses, parseProcessTable, portHolder, processTreeRss, restartedBy } from "../src/index.ts";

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
  const table = parseProcessTable(
    [
      "  PID  PPID  PGID   RSS COMMAND",
      "  100     1   100  1000 /bin/sh",
      "  101   100   100  2000 /bin/sh",
      "  102   101   102   500 /bin/sh",
      "  103     1   100   250 /bin/sh",
      "  200     1   200  9999 /usr/local/bin/node",
      "garbage",
    ].join("\n"),
  );

  it("parses ps output, skipping lines that are not rows", () => {
    expect(table).toHaveLength(5);
    expect(table[0]).toEqual({ pid: 100, ppid: 1, pgid: 100, rssKb: 1000, name: "sh" });
  });

  it("sums the RSS of the process, its descendants and its process group, in bytes", () => {
    expect(processTreeRss(table, 100)).toBe((1000 + 2000 + 500 + 250) * 1024);
    expect(processTreeRss(table, 200)).toBe(9999 * 1024);
    expect(processTreeRss(table, 999)).toBe(0);
  });

  it("names the program holding a port only when no listener is the dev server's own, and never when nothing is listed or the server is not in the table", () => {
    expect(portHolder(table, 100, [102])).toBeUndefined();
    expect(portHolder(table, 100, [103])).toBeUndefined();
    expect(portHolder(table, 100, [200, 101])).toBeUndefined();
    expect(portHolder(table, 100, [200])).toBe("node");
    expect(portHolder(table, 100, [])).toBeUndefined();
    expect(portHolder(table, 999, [200])).toBeUndefined();
    expect(portHolder([], 100, [200])).toBeUndefined();
    expect(portHolder(table, 100, [201])).toBe("process 201");
  });

  it("takes a listener outside the run command's processes for its own only when it carries the run's mark or descends from a process that does, however young it is", () => {
    const rows = [...table, ...parseProcessTable(["  300     1   300    10 /usr/local/bin/node", "  301   300   300    10 /usr/bin/python3", "  302     1   302    10 /usr/local/bin/node"].join("\n"))];
    expect(portHolder(rows, 100, [300])).toBe("node");
    expect(portHolder(rows, 100, [300], [], new Set([300]))).toBeUndefined();
    expect(portHolder(rows, 100, [301], [], new Set([300]))).toBeUndefined();
    expect(portHolder(rows, 100, [302], [], new Set([300]))).toBe("node");
  });

  it("names a listener inside another Instance's run command as the holder", () => {
    const rows = [...table, ...parseProcessTable(["  400     1   400    10 /bin/sh", "  401   400   400    10 /usr/local/bin/node"].join("\n"))];
    expect(portHolder(rows, 100, [401])).toBe("node");
    expect(portHolder(rows, 100, [401], [400])).toBe("node");
    expect(portHolder(rows, 100, [102], [400])).toBeUndefined();
  });

  it("takes a container runtime's port forwarder for the run command's own, whenever it started, by the program its command line runs", () => {
    for (const command of [
      "/Applications/Docker.app/Contents/MacOS/com.docker.backend services",
      "/usr/bin/docker-proxy -proto tcp -host-ip 0.0.0.0 -host-port 3000 -container-ip 172.17.0.2 -container-port 3000",
      "rootlesskit --net=slirp4netns dockerd",
      "/opt/podman/bin/gvproxy -listen-qemu unix:///tmp/qemu.sock",
      "/Applications/OrbStack.app/Contents/Frameworks/OrbStack Helper.app/Contents/MacOS/OrbStack Helper vmgr",
    ]) {
      expect(portHolder([...table, ...parseProcessTable(`  300     1   300    10 ${command}`)], 100, [300])).toBeUndefined();
    }
    expect(portHolder([...table, ...parseProcessTable("  300     1   300    10 /usr/local/bin/docker compose up")], 100, [300])).toBe("docker");
    expect(portHolder([...table, ...parseProcessTable("  300     1   300    10 /usr/bin/node /srv/docker-proxy-docs/server.js")], 100, [300])).toBe("node");
    expect(portHolder([...table, ...parseProcessTable("  300     1   300    10 /usr/local/bin/node lib/docker-proxy --port 3000")], 100, [300])).toBe("node");
    expect(portHolder([...table, ...parseProcessTable("  300     1   300    10 /usr/bin/python3 vendor/gvproxy")], 100, [300])).toBe("python3");
  });

  it("holds as an Instance's processes its run command's tree and group, every process carrying the run's mark and their descendants, and nothing of another Instance", () => {
    const rows = [
      ...table,
      ...parseProcessTable(
        [
          "  300     1   299    10 /usr/local/bin/node",
          "  301   300   299    10 /usr/bin/python3",
          "  400     1   400    10 /bin/sh",
          "  401   400   400    10 /usr/local/bin/node",
          "  500     1   500    10 /usr/local/bin/node",
          "  900     1   900    10 PM2 v5.3.0: God Daemon",
          "  901   900   900    10 /usr/local/bin/node /repo/server.js",
          "  902   900   900    10 /usr/local/bin/node /other/project/api.js",
        ].join("\n"),
      ),
    ];
    const held = (marked: number[], otherRoots: number[] = []) => [...instanceProcesses(rows, 100, new Set(marked), otherRoots)].sort((a, b) => a - b);
    expect(held([])).toEqual([100, 101, 102, 103]);
    expect(held([300])).toEqual([100, 101, 102, 103, 300, 301]);
    expect(held([901])).toEqual([100, 101, 102, 103, 901]);
    expect(held([401], [400])).toEqual([100, 101, 102, 103]);
    expect([...instanceProcesses(rows, 999, new Set([500]))]).toEqual([500]);
  });

  it("names the program that started a stopped run's process again and the process it started, and nobody for an orphan", () => {
    const rows = parseProcessTable(
      [
        "  900     1   900    10 /usr/local/bin/supervisor",
        "  905   900   900    10 /usr/local/bin/node /repo/server.js",
        "  906   905   900    10 /usr/bin/python3 worker.py",
        "  910     1   910    10 /usr/local/bin/node /repo/orphan.js",
      ].join("\n"),
    );
    expect(restartedBy(rows, new Set([905, 906]))).toEqual({ supervisor: "supervisor", app: "node" });
    expect(restartedBy(rows, new Set([910]))).toBeUndefined();
    expect(restartedBy(rows, new Set())).toBeUndefined();
  });

  it("names each process by the program its command line runs", () => {
    expect(
      parseProcessTable(
        [
          "  7   1   7  100 /Applications/My App.app/Contents/MacOS/My App --flag",
          "  8   1   8  100 sh -c next dev",
          "9 1 9 100 /opt/hostedtoolcache/node/22.12.0/x64/bin/node /home/runner/work/app/server.js",
          "garbage",
        ].join("\n"),
      ),
    ).toEqual([
      { pid: 7, ppid: 1, pgid: 7, rssKb: 100, name: "My App" },
      { pid: 8, ppid: 1, pgid: 8, rssKb: 100, name: "sh" },
      { pid: 9, ppid: 1, pgid: 9, rssKb: 100, name: "node" },
    ]);
  });
});
