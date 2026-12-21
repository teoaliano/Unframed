import { describe, expect, it } from "vitest";
import { INSTANCE_IDLE_MS, countsAsChange, evictionsOverBudget, idleToStop, instanceMemoryBudget, instanceProcesses, leftListening, parseProcessTable, portHolder, processTreeRss, restartedBy } from "../src/index.ts";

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
      "  PID  PPID  PGID   RSS TTY COMMAND",
      "  100     1   100  1000 ?? /bin/sh",
      "  101   100   100  2000 ?? /bin/sh",
      "  102   101   102   500 ?? /bin/sh",
      "  103     1   100   250 ?? /bin/sh",
      "  200     1   200  9999 ?? /usr/local/bin/node",
      "garbage",
    ].join("\n"),
  );

  it("parses ps output, skipping lines that are not rows", () => {
    expect(table).toHaveLength(5);
    expect(table[0]).toEqual({ pid: 100, ppid: 1, pgid: 100, rssKb: 1000, terminal: false, name: "sh" });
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
    const rows = [...table, ...parseProcessTable(["  300     1   300    10 ?? /usr/local/bin/node", "  301   300   300    10 ?? /usr/bin/python3", "  302     1   302    10 ?? /usr/local/bin/node"].join("\n"))];
    expect(portHolder(rows, 100, [300])).toBe("node");
    expect(portHolder(rows, 100, [300], [], new Set([300]))).toBeUndefined();
    expect(portHolder(rows, 100, [301], [], new Set([300]))).toBeUndefined();
    expect(portHolder(rows, 100, [302], [], new Set([300]))).toBe("node");
  });

  it("names a listener inside another Instance's run command as the holder", () => {
    const rows = [...table, ...parseProcessTable(["  400     1   400    10 ?? /bin/sh", "  401   400   400    10 ?? /usr/local/bin/node"].join("\n"))];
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
      expect(portHolder([...table, ...parseProcessTable(`  300     1   300    10 ?? ${command}`)], 100, [300])).toBeUndefined();
    }
    expect(portHolder([...table, ...parseProcessTable("  300     1   300    10 ?? /usr/local/bin/docker compose up")], 100, [300])).toBe("docker");
    expect(portHolder([...table, ...parseProcessTable("  300     1   300    10 ?? /usr/bin/node /srv/docker-proxy-docs/server.js")], 100, [300])).toBe("node");
    expect(portHolder([...table, ...parseProcessTable("  300     1   300    10 ?? /usr/local/bin/node lib/docker-proxy --port 3000")], 100, [300])).toBe("node");
    expect(portHolder([...table, ...parseProcessTable("  300     1   300    10 ?? /usr/bin/python3 vendor/gvproxy")], 100, [300])).toBe("python3");
  });

  it("holds as an Instance's processes its run command's tree and group, and a process outside them only when it carries the run's mark and listens on the Instance's port, with its marked descendants", () => {
    const rows = [
      ...table,
      ...parseProcessTable(
        [
          "  104   101   104    10 ?? /usr/local/bin/node worker.js",
          "  300     1   300    10 ?? /usr/local/bin/node server.js",
          "  301   300   300    10 ?? /usr/local/bin/node worker.js",
          "  302   300   300    10 ?? /bin/zsh",
          "  303   302   300    10 ?? /usr/local/bin/node marked-under-a-shell.js",
          "  304   300   300    10 ?? /usr/bin/python3 unmarked.py",
          "  400     1   400    10 ?? /bin/sh",
          "  401   400   400    10 ?? /usr/local/bin/node",
          "  500     1   500    10 ?? /usr/local/bin/node /repo/node_modules/.bin/turbo daemon",
        ].join("\n"),
      ),
    ];
    const held = (marked: number[], listeners: number[] = [], otherRoots: number[] = []) => [...instanceProcesses(rows, { root: 100, marked: new Set(marked), listeners, otherRoots })].sort((a, b) => a - b);
    expect(held([])).toEqual([100, 101, 102, 103, 104]);
    expect(held([300, 301, 303, 500])).toEqual([100, 101, 102, 103, 104]);
    expect(held([300, 301, 303, 500], [300])).toEqual([100, 101, 102, 103, 104, 300, 301]);
    expect(held([300, 301], [301])).toEqual([100, 101, 102, 103, 104, 301]);
    expect(held([], [300])).toEqual([100, 101, 102, 103, 104]);
    expect(held([401], [401], [400])).toEqual([100, 101, 102, 103, 104]);
    expect([...instanceProcesses(rows, { root: undefined, marked: new Set([300]), listeners: [300] })]).toEqual([300]);
  });

  it("never holds a process with a terminal, a terminal multiplexer, an agent or an editor outside the run command's group, nor anything under one, even when it carries the run's mark", () => {
    const rows = parseProcessTable(
      [
        "  100     1   100    10 ?? /bin/sh -c npm run dev",
        "  101   100   100    10 ttys001 /usr/local/bin/node vite",
        "  102   100   102    10 ttys002 /bin/zsh -l",
        "  103   102   102    10 ttys002 /usr/bin/vim notes.md",
        "  104   100   104    10 ?? /usr/local/bin/node watcher.js",
        "  200     1   200    10 ?? tmux new-session -d",
        "  201   200   201    10 ttys003 -zsh",
        "  202   201   202    10 ttys003 /usr/local/bin/node server.js",
        "  300     1   300    10 ?? /usr/local/bin/node server.js",
        "  301   300   301    10 ?? /usr/bin/gpg-agent --daemon",
        "  302   301   300    10 ?? /usr/local/bin/node helper.js",
        "  500     1   500    10 ?? /usr/bin/ssh-agent",
        "  600     1   600    10 ?? /usr/bin/emacs --daemon",
        "  601   600   601    10 ?? /bin/sh -c npm run dev",
        "  602   601   601    10 ?? /usr/local/bin/node server.js",
      ].join("\n"),
    );
    const marked = new Set(rows.map((row) => row.pid));
    const held = (listeners: number[]) => [...instanceProcesses(rows, { root: 100, marked, listeners })].sort((a, b) => a - b);
    expect(held([])).toEqual([100, 101, 104]);
    expect(held([202])).toEqual([100, 101, 104]);
    expect(held([300])).toEqual([100, 101, 104, 300]);
    expect(held([500, 600])).toEqual([100, 101, 104]);
    expect(held([302, 602])).toEqual([100, 101, 104]);
  });

  it("names a listener the run started that Stop leaves running because it may be the person's, and nobody once the listeners are the run's own or another program's", () => {
    const rows = parseProcessTable(
      [
        "  200     1   200    10 ?? tmux new-session -d",
        "  201   200   201    10 ttys003 -zsh",
        "  202   201   202    10 ttys003 /usr/local/bin/node server.js",
        "  300     1   300    10 ?? /usr/local/bin/node server.js",
        "  301   300   300    10 ?? /usr/bin/ruby -run -e httpd",
        "  700     1   700    10 ?? /usr/local/bin/node bystander.js",
      ].join("\n"),
    );
    const marked = new Set([200, 201, 202, 300]);
    expect(leftListening(rows, { root: undefined, marked, listeners: [202] })).toBe("node");
    expect(leftListening(rows, { root: undefined, marked, listeners: [301] })).toBe("ruby");
    expect(leftListening(rows, { root: undefined, marked, listeners: [300] })).toBeUndefined();
    expect(leftListening(rows, { root: undefined, marked, listeners: [700] })).toBeUndefined();
    expect(leftListening(rows, { root: undefined, marked, listeners: [] })).toBeUndefined();
  });

  it("names the program that started a stopped process again under the same parent, only when the new process carries the run's mark", () => {
    const stopped = parseProcessTable(
      [
        "  905   900   900    10 ?? /usr/local/bin/node /repo/server.js",
        "  906   905   900    10 ?? /usr/bin/python3 worker.py",
        "  910     1   910    10 ?? /usr/local/bin/node /repo/orphan.js",
      ].join("\n"),
    );
    const after = parseProcessTable(
      [
        "  900     1   900    10 ?? /usr/local/bin/supervisor",
        "  907   900   900    10 ?? /usr/local/bin/node /repo/server.js",
        "  908   900   900    10 ?? /usr/local/bin/node /other/app.js",
        "  911     1   911    10 ?? /usr/local/bin/node /repo/orphan.js",
      ].join("\n"),
    );
    const before = new Set([900, 905, 906, 910]);
    expect(restartedBy(after, stopped, new Set([907]), before)).toEqual({ supervisor: "supervisor", app: "node" });
    expect(restartedBy(after, stopped, new Set(), before)).toBeUndefined();
    expect(restartedBy(after, stopped, new Set([911]), before)).toBeUndefined();
    expect(restartedBy(after, [], new Set([907]), before)).toBeUndefined();
  });

  it("never counts as a restart a marked process that ran beside the stopped one all along, only one the scan before Stop did not find", () => {
    const stopped = parseProcessTable("  905   900   900    10 ?? /usr/local/bin/node /repo/server.js");
    const after = parseProcessTable(
      [
        "  900     1   900    10 ?? /bin/bash run.sh",
        "  904   900   900    10 ?? /usr/bin/python3 worker.py",
        "  907   900   900    10 ?? /usr/local/bin/node /repo/server.js",
      ].join("\n"),
    );
    const before = new Set([900, 904, 905]);
    expect(restartedBy(after, stopped, new Set([904]), before)).toBeUndefined();
    expect(restartedBy(after, stopped, new Set([904, 907]), before)).toEqual({ supervisor: "bash", app: "node" });
  });

  it("names each process by the program its command line runs", () => {
    expect(
      parseProcessTable(
        [
          "  7   1   7  100 ?? /Applications/My App.app/Contents/MacOS/My App --flag",
          "  8   1   8  100 pts/0 sh -c next dev",
          "9 1 9 100 ? /opt/hostedtoolcache/node/22.12.0/x64/bin/node /home/runner/work/app/server.js",
          "garbage",
        ].join("\n"),
      ),
    ).toEqual([
      { pid: 7, ppid: 1, pgid: 7, rssKb: 100, terminal: false, name: "My App" },
      { pid: 8, ppid: 1, pgid: 8, rssKb: 100, terminal: true, name: "sh" },
      { pid: 9, ppid: 1, pgid: 9, rssKb: 100, terminal: false, name: "node" },
    ]);
  });
});
