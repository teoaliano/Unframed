import { describe, expect, it } from "vitest";
import { INSTANCE_IDLE_MS, countsAsChange, evictionsOverBudget, idleToStop, instanceMemoryBudget, parseProcessTable, portHolder, processTreeRss, separateListeners } from "../src/index.ts";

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
      "  PID  PPID  PGID   RSS     ELAPSED COMMAND",
      "  100     1   100  1000       00:05 /bin/sh",
      "  101   100   100  2000       00:05 /bin/sh",
      "  102   101   102   500       00:05 /bin/sh",
      "  103     1   100   250       00:05 /bin/sh",
      "  200     1   200  9999  1-02:03:04 /usr/local/bin/node",
      "garbage",
    ].join("\n"),
  );

  it("parses ps output, skipping lines that are not rows", () => {
    expect(table).toHaveLength(5);
    expect(table[0]).toEqual({ pid: 100, ppid: 1, pgid: 100, rssKb: 1000, ageSeconds: 5, name: "sh" });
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

  it("takes a listener that started with or after the run command, as a daemon the command launched, for the command's own", () => {
    const withDaemon = (age: string) => [...table, ...parseProcessTable(`  300     1   300    10       ${age} /usr/local/bin/node`)];
    expect(portHolder(withDaemon("00:02"), 100, [300])).toBeUndefined();
    expect(portHolder(withDaemon("00:05"), 100, [300])).toBeUndefined();
    expect(portHolder(withDaemon("00:06"), 100, [300])).toBe("node");
  });

  it("names a listener inside another Instance's run command as the holder, however young it is", () => {
    const rows = [...table, ...parseProcessTable(["  400     1   400    10       00:03 /bin/sh", "  401   400   400    10       00:02 /usr/local/bin/node"].join("\n"))];
    expect(portHolder(rows, 100, [401])).toBeUndefined();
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
      expect(portHolder([...table, ...parseProcessTable(`  300     1   300    10  3-00:00:00 ${command}`)], 100, [300])).toBeUndefined();
    }
    expect(portHolder([...table, ...parseProcessTable("  300     1   300    10  3-00:00:00 /usr/local/bin/docker compose up")], 100, [300])).toBe("docker");
    expect(portHolder([...table, ...parseProcessTable("  300     1   300    10  3-00:00:00 /usr/bin/node /srv/docker-proxy-docs/server.js")], 100, [300])).toBe("node");
    expect(portHolder([...table, ...parseProcessTable("  300     1   300    10  3-00:00:00 /usr/local/bin/node lib/docker-proxy --port 3000")], 100, [300])).toBe("node");
    expect(portHolder([...table, ...parseProcessTable("  300     1   300    10  3-00:00:00 /usr/bin/python3 vendor/gvproxy")], 100, [300])).toBe("python3");
  });

  it("picks the run command's own listeners that sit outside its process group, which stopping that group would leave running", () => {
    const rows = [
      ...table,
      ...parseProcessTable(
        [
          "  300     1   299    10       00:02 /usr/local/bin/node",
          "  301   300   299    10       00:02 /usr/local/bin/node",
          "  400     1   400    10       00:03 /bin/sh",
          "  401   400   400    10       00:02 /usr/local/bin/node",
          "  500     1   500    10  3-00:00:00 /usr/bin/docker-proxy -proto tcp",
          "  600     1   600    10       00:01 /usr/local/bin/node",
          "  700     1   700    10       00:01 /usr/local/bin/engine",
          "  701   700   700    10       00:01 /usr/local/bin/node",
        ].join("\n"),
      ),
    ];
    const pids = (listeners: number[], otherRoots: number[] = [], keep: number[] = []) => separateListeners(rows, 100, listeners, otherRoots, keep).map((row) => [row.pid, row.pgid]);
    expect(pids([101])).toEqual([]);
    expect(pids([102])).toEqual([[102, 102]]);
    expect(pids([300, 301])).toEqual([
      [300, 299],
      [301, 299],
    ]);
    expect(pids([200])).toEqual([]);
    expect(pids([500])).toEqual([]);
    expect(pids([401], [400])).toEqual([]);
    expect(pids([600])).toEqual([[600, 600]]);
    expect(pids([701], [], [700])).toEqual([]);
    expect(separateListeners(rows, 999, [300])).toEqual([]);
  });

  it("names a separate listener's process group only when every process in it started with or after the run command", () => {
    const rows = [
      ...table,
      ...parseProcessTable(
        [
          "  900     1   900    10  3-00:00:00 PM2 v5.3.0: God Daemon",
          "  901   900   900    10       00:02 /usr/local/bin/node /repo/server.js",
          "  902   900   900    10  2-00:00:00 /usr/local/bin/node /other/project/api.js",
          "  910     1   910    10       00:02 /usr/local/bin/node",
          "  911   910   910    10       00:01 /usr/local/bin/node",
        ].join("\n"),
      ),
    ];
    expect(separateListeners(rows, 100, [901]).map((row) => [row.pid, row.pgid])).toEqual([[901, undefined]]);
    expect(separateListeners(rows, 100, [911]).map((row) => [row.pid, row.pgid])).toEqual([[911, 910]]);
  });

  it("reads each process's age from ps, in its day, hour, minute and second forms, and names it by the program its command line runs", () => {
    expect(
      parseProcessTable(
        [
          "  7   1   7  100   1-02:03:04 /Applications/My App.app/Contents/MacOS/My App --flag",
          "  8   1   8  100    02:03:04 sh -c next dev",
          "9 1 9 100 00:04 /opt/hostedtoolcache/node/22.12.0/x64/bin/node /home/runner/work/app/server.js",
          "garbage",
        ].join("\n"),
      ),
    ).toEqual([
      { pid: 7, ppid: 1, pgid: 7, rssKb: 100, ageSeconds: 93784, name: "My App" },
      { pid: 8, ppid: 1, pgid: 8, rssKb: 100, ageSeconds: 7384, name: "sh" },
      { pid: 9, ppid: 1, pgid: 9, rssKb: 100, ageSeconds: 4, name: "node" },
    ]);
  });
});
