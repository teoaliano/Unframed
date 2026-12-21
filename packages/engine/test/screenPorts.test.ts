import http from "node:http";
import net from "node:net";
import type { Instance } from "@unframed/contracts";
import { SHARED_STORAGE_LIMIT, stateRoute, STORAGE_EVENTS_PATH, STORAGE_PATH } from "@unframed/domain";
import { beforeEach, describe, expect, it } from "vitest";
import { ORDER_WAIT_MS, RESERVATION_CHARS, RESERVATION_WRITES, RESERVATIONS, SharedStorage } from "../src/instances/sharedStorage.ts";
import { makeRepo, putScreen, repoEngineEnv, screenShapesOf } from "./gitRepos.ts";
import { rawRequest, startEngine } from "./harness.ts";
import type { TestRpcClient } from "./rpcClient.ts";

const eventually = async <T>(read: () => Promise<T>, accept: (value: T) => boolean, timeoutMs = 20_000): Promise<T> => {
  const started = Date.now();
  for (;;) {
    const value = await read();
    if (accept(value)) return value;
    if (Date.now() - started > timeoutMs) throw new Error(`Timed out; last value: ${JSON.stringify(value)}`);
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
};

const answers = (port: number): Promise<boolean> =>
  new Promise((resolve) => {
    const socket = net.connect({ host: "127.0.0.1", port });
    socket.setTimeout(500);
    socket.once("connect", () => {
      socket.destroy();
      resolve(true);
    });
    socket.once("error", () => resolve(false));
    socket.once("timeout", () => {
      socket.destroy();
      resolve(false);
    });
  });

const becomes = (rpc: TestRpcClient, project: string, id: string, state: Instance["state"]) =>
  eventually(
    () => rpc.call("instances.status", { project, id }),
    (instance) => instance.state === state,
  );

const twoLiveBranches = async () => {
  const root = await makeRepo();
  const engine = await startEngine({ env: await repoEngineEnv({ UNFRAMED_TEST_CANVAS: "1" }) });
  const rpc = await engine.rpc();
  const added = await rpc.call("repositories.add", { path: root });
  const project = added.name;
  const a = added.instance.id;
  await becomes(rpc, project, a, "stopped");
  const b = (await rpc.call("instances.create", { project })).id;
  await becomes(rpc, project, b, "stopped");
  const live = await rpc.call("instances.start", { project, id: a });
  await rpc.call("instances.start", { project, id: b });
  const portOf = async (instance: string, shape: string, holdsState = false) => (await rpc.call("instances.screenPort", { project, instance, shape, holdsState })).port;
  const change = (put: any[], remove: string[] = []) => rpc.call("testCanvas.apply", { project, change: { put, remove }, origin: { kind: "server", id: "test" } });
  return { engine, rpc, project, a, b, proxy: live.proxyPort!, portOf, change };
};

const page = (port: number, extra: Record<string, string> = {}) => ({ host: `127.0.0.1:${port}`, origin: `http://127.0.0.1:${port}`, "sec-fetch-site": "same-origin", ...extra });

const bridgeOf = async (port: number, extra: Record<string, string | undefined> = {}) => (await rawRequest(port, "/__unframed/bridge.js", { headers: { host: `127.0.0.1:${port}`, "sec-fetch-site": "same-origin", ...extra } })).text;

const sent = new Map<string, number>();

beforeEach(() => sent.clear());

const write = (port: number, body: { readonly client?: unknown; readonly seq?: number; readonly [key: string]: unknown }, extra: Record<string, string> = {}) => {
  const client = String(body.client);
  const seq = body.seq ?? sent.get(client) ?? 0;
  sent.set(client, Math.max(sent.get(client) ?? 0, seq + 1));
  return rawRequest(port, STORAGE_PATH, { method: "POST", body: JSON.stringify({ seq, ...body }), headers: { ...page(port), "content-type": "application/json", ...extra } });
};

interface StreamEvent {
  readonly type: string;
  readonly data: any;
}

const eventsOf = (port: number, client: string) =>
  new Promise<{ readonly next: () => Promise<StreamEvent>; readonly close: () => void }>((resolve, reject) => {
    const request = http.get({ host: "127.0.0.1", port, path: `${STORAGE_EVENTS_PATH}?client=${client}`, headers: { host: `127.0.0.1:${port}`, "sec-fetch-site": "same-origin" } }, (res) => {
      let text = "";
      const arrived: StreamEvent[] = [];
      const waiting: Array<(event: StreamEvent) => void> = [];
      res.on("data", (chunk: Buffer) => {
        text += chunk.toString("utf8");
        const blocks = text.split("\n\n");
        text = blocks.pop()!;
        for (const block of blocks) {
          const lines = block.split("\n");
          const data = lines.find((line) => line.startsWith("data: "));
          if (data === undefined) continue;
          const event = { type: lines.find((line) => line.startsWith("event: "))?.slice("event: ".length) ?? "message", data: JSON.parse(data.slice("data: ".length)) };
          const take = waiting.shift();
          if (take === undefined) arrived.push(event);
          else take(event);
        }
      });
      const next = () => {
        const event = arrived.shift();
        return event === undefined ? new Promise<StreamEvent>((done) => waiting.push(done)) : Promise.resolve(event);
      };
      resolve({ next, close: () => request.destroy() });
    });
    request.on("error", reject);
  });

const clientOf = (bridge: string) => /"client":"([^"]+)"/.exec(bridge)![1]!;

describe("a Screen's own port on its branch's proxy", () => {
  it("is given only to a Screen of that branch: another branch's Screen, a record that is not a shape and a shape that never arrives are refused, and a Screen that arrives a moment late is served", { timeout: 40_000 }, async () => {
    const { rpc, project, a, b, portOf } = await twoLiveBranches();
    await putScreen(rpc, project, "shape:theirs", b, "a5");
    await expect(portOf(a, "shape:theirs")).rejects.toMatchObject({ code: "bad_request", message: "That shape is not a Screen of this branch." });
    await expect(portOf(a, "document:document")).rejects.toMatchObject({ code: "bad_request" });
    const started = Date.now();
    await expect(portOf(a, "shape:never")).rejects.toMatchObject({ code: "bad_request" });
    expect(Date.now() - started).toBeGreaterThanOrEqual(2500);
    const late = portOf(a, "shape:late");
    await new Promise((resolve) => setTimeout(resolve, 400));
    await putScreen(rpc, project, "shape:late", a, "a6");
    expect(await answers(await late)).toBe(true);
    expect(await answers(await portOf(b, "shape:theirs"))).toBe(true);
  });

  it("closes when its Screen is deleted or moved to another branch, and leaves the branch's other Screens' ports open", { timeout: 40_000 }, async () => {
    const { rpc, project, a, b, proxy, portOf, change } = await twoLiveBranches();
    const gone = await putScreen(rpc, project, "shape:gone", a, "a5");
    const moved = await putScreen(rpc, project, "shape:moved", a, "a6");
    const kept = await putScreen(rpc, project, "shape:kept", a, "a7");
    const [gonePort, movedPort, keptPort] = await Promise.all([portOf(a, gone.id), portOf(a, moved.id), portOf(a, kept.id)]);
    await change([], [gone.id]);
    await eventually(() => answers(gonePort), (open) => !open);
    const current = (await screenShapesOf(rpc, project)).find((shape) => shape.id === moved.id);
    await change([{ ...current, props: { ...current.props, instance: b } }]);
    await eventually(() => answers(movedPort), (open) => !open);
    expect(await answers(keptPort)).toBe(true);
    expect(await answers(proxy)).toBe(true);
    await expect(portOf(a, moved.id)).rejects.toMatchObject({ code: "bad_request" });
    expect(await answers(await portOf(b, moved.id))).toBe(true);
    await change([gone]);
    expect(await answers(await portOf(a, gone.id))).toBe(true);
  });
});

describe("a Screen removed while its port opens", () => {
  it("leaves no port open: the port is refused or closes, whichever of the removal and the opening comes first", { timeout: 60_000 }, async () => {
    const { rpc, project, a, portOf, change } = await twoLiveBranches();
    const opened: number[] = [];
    for (let round = 0; round < 8; round += 1) {
      const screen = await putScreen(rpc, project, `shape:brief${round}`, a, `a${round + 2}V`);
      const [port] = await Promise.allSettled([portOf(a, screen.id), change([], [screen.id])]);
      if (port.status === "fulfilled") opened.push(port.value);
    }
    for (const port of opened) await eventually(() => answers(port), (open) => !open);
  });
});

describe("localStorage shared among a branch's Screens", () => {
  it("seeds each Screen of the branch with what another Screen wrote, and no Screen of another branch, the main proxy port or a script another site loads", { timeout: 40_000 }, async () => {
    const { rpc, project, a, b, proxy, portOf } = await twoLiveBranches();
    await putScreen(rpc, project, "shape:one", a, "a5");
    await putScreen(rpc, project, "shape:two", a, "a6");
    await putScreen(rpc, project, "shape:other", b, "a7");
    const [one, two, other] = await Promise.all([portOf(a, "shape:one"), portOf(a, "shape:two"), portOf(b, "shape:other")]);

    expect(await bridgeOf(two)).toContain(STORAGE_EVENTS_PATH);
    expect((await write(one, { client: "one", set: [["token", "t-1"], ["theme", "dark"]], remove: [] })).status).toBe(204);
    expect((await write(one, { client: "one", set: [], remove: ["theme"] })).status).toBe(204);
    expect(await bridgeOf(two)).toContain('[["token","t-1"]]');
    expect(await bridgeOf(one)).toContain('[["token","t-1"]]');

    expect(await bridgeOf(other)).not.toContain("t-1");
    for (const site of ["cross-site", "same-site", undefined]) expect(await bridgeOf(two, { "sec-fetch-site": site })).not.toContain("t-1");
    const main = await bridgeOf(proxy);
    expect(main).not.toContain("t-1");
    expect(main).not.toContain(STORAGE_EVENTS_PATH);

    expect((await write(two, { client: "two", set: [["token", "evil"]], remove: [] }, { origin: `http://127.0.0.1:${one}` })).status).toBe(403);
    expect((await write(two, { client: "two", set: [["token", "evil"]], remove: [] }, { "sec-fetch-site": "cross-site" })).status).toBe(404);
    expect((await write(proxy, { client: "main", set: [["token", "evil"]], remove: [] })).status).toBe(404);
    expect((await write(two, { client: "two", set: "nope" })).status).toBe(400);
    expect((await write(two, { client: "two", seq: -1, set: [], remove: [] })).status).toBe(400);
    expect((await write(two, { client: "two", seq: 0.5, set: [], remove: [] })).status).toBe(400);
    expect(await bridgeOf(two)).toContain('[["token","t-1"]]');

    await rpc.call("instances.stop", { project, id: a });
    await rpc.call("instances.start", { project, id: a });
    expect(await bridgeOf(await portOf(a, "shape:two"))).toContain('[["token","t-1"]]');
  });

  it("pushes a change to the branch's other open Screens, not back to the Screen that made it", { timeout: 40_000 }, async () => {
    const { rpc, project, a, portOf } = await twoLiveBranches();
    await putScreen(rpc, project, "shape:one", a, "a5");
    await putScreen(rpc, project, "shape:two", a, "a6");
    const [one, two] = await Promise.all([portOf(a, "shape:one"), portOf(a, "shape:two")]);
    const [oneClient, twoClient] = [clientOf(await bridgeOf(one)), clientOf(await bridgeOf(two))];
    const theirs = await eventsOf(two, twoClient);
    const own = await eventsOf(one, oneClient);
    await write(one, { client: oneClient, set: [["token", "t-2"]], remove: [] });
    expect(await theirs.next()).toEqual({ type: "message", data: { set: [["token", "t-2"]], remove: [] } });
    await write(two, { client: twoClient, set: [], remove: ["token"] });
    expect(await own.next()).toEqual({ type: "message", data: { set: [], remove: ["token"] } });
    theirs.close();
    own.close();
  });

  it("hands a Screen the writes made after its seed and before its events stream connected", { timeout: 40_000 }, async () => {
    const { rpc, project, a, portOf } = await twoLiveBranches();
    await putScreen(rpc, project, "shape:one", a, "a5");
    await putScreen(rpc, project, "shape:two", a, "a6");
    const [one, two] = await Promise.all([portOf(a, "shape:one"), portOf(a, "shape:two")]);
    const bridge = await bridgeOf(two);
    expect(bridge).not.toContain("t-5");
    const client = clientOf(bridge);
    expect((await write(one, { client: "one", set: [["token", "t-5"]], remove: [] })).status).toBe(204);
    const late = await eventsOf(two, client);
    expect(await late.next()).toEqual({ type: "message", data: { set: [["token", "t-5"]], remove: [] } });
    late.close();
  });

  it("does not hand a Screen an earlier write to a key the Screen itself wrote since its seed", { timeout: 40_000 }, async () => {
    const { rpc, project, a, portOf } = await twoLiveBranches();
    await putScreen(rpc, project, "shape:one", a, "a5");
    await putScreen(rpc, project, "shape:two", a, "a6");
    const [one, two] = await Promise.all([portOf(a, "shape:one"), portOf(a, "shape:two")]);
    const client = clientOf(await bridgeOf(two));
    expect((await write(one, { client: "one", set: [["token", "a"], ["theme", "dark"]], remove: [] })).status).toBe(204);
    expect((await write(two, { client, set: [["token", "b"]], remove: [] })).status).toBe(204);
    const late = await eventsOf(two, client);
    expect(await late.next()).toEqual({ type: "message", data: { set: [["theme", "dark"]], remove: [] } });
    late.close();
    expect(await bridgeOf(two)).toContain('["token","b"]');
  });

  it("waits for a write still arriving before it seeds a Screen, and keeps a value past the cap out of the snapshot", { timeout: 40_000 }, async () => {
    const { rpc, project, a, portOf } = await twoLiveBranches();
    await putScreen(rpc, project, "shape:one", a, "a5");
    await putScreen(rpc, project, "shape:two", a, "a6");
    const [one, two] = await Promise.all([portOf(a, "shape:one"), portOf(a, "shape:two")]);
    const body = JSON.stringify({ client: "one", seq: 0, set: [["token", "t-3"]], remove: [] });
    const slow = http.request({ host: "127.0.0.1", port: one, path: STORAGE_PATH, method: "POST", headers: { ...page(one), "content-type": "application/json", "content-length": String(Buffer.byteLength(body)) } });
    slow.write(body.slice(0, 10));
    await new Promise((resolve) => setTimeout(resolve, 100));
    const seeded = bridgeOf(two);
    await new Promise((resolve) => setTimeout(resolve, 300));
    slow.end(body.slice(10));
    expect(await seeded).toContain('[["token","t-3"]]');

    expect((await write(one, { client: "one", seq: 1, set: [["big", "x".repeat(SHARED_STORAGE_LIMIT)]], remove: [] })).status).toBe(204);
    const after = await bridgeOf(two);
    expect(after).toContain('[["token","t-3"]]');
    expect(after).not.toContain("xxxxxxxxxx");
  });

  it("keeps a Screen the canvas says shows a saved state out of the sharing, through its own navigations, until the canvas asks for its port without one", { timeout: 40_000 }, async () => {
    const { rpc, project, a, portOf } = await twoLiveBranches();
    await putScreen(rpc, project, "shape:one", a, "a5");
    await putScreen(rpc, project, "shape:held", a, "a6");
    const one = await portOf(a, "shape:one");
    expect((await write(one, { client: "one", seq: 0, set: [["token", "t-4"]], remove: [] })).status).toBe(204);
    const held = await portOf(a, "shape:held", true);
    const navigate = (route: string, site: string) => rawRequest(held, route, { headers: { host: `127.0.0.1:${held}`, "sec-fetch-mode": "navigate", "sec-fetch-site": site } });
    const shares = async () => {
      const bridge = await bridgeOf(held);
      return { seeded: bridge.includes("t-4"), synced: bridge.includes(STORAGE_EVENTS_PATH), writes: (await write(held, { client: "held", seq: 0, set: [["held", "1"]], remove: [] })).status };
    };

    expect(await shares()).toEqual({ seeded: false, synced: false, writes: 404 });
    await navigate("/next", "same-origin");
    expect(await shares()).toEqual({ seeded: false, synced: false, writes: 404 });
    expect(await portOf(a, "shape:held", false)).toBe(held);
    expect(await shares()).toEqual({ seeded: true, synced: true, writes: 204 });
  });

  it("lets no page another site opens change whether a Screen shares: a navigation with or without a state token neither stops nor starts it", { timeout: 40_000 }, async () => {
    const { rpc, project, a, portOf } = await twoLiveBranches();
    await putScreen(rpc, project, "shape:one", a, "a5");
    await putScreen(rpc, project, "shape:held", a, "a6");
    const [one, held] = await Promise.all([portOf(a, "shape:one"), portOf(a, "shape:held", true)]);
    expect((await write(one, { client: "one", seq: 0, set: [["token", "t-6"]], remove: [] })).status).toBe(204);
    const { token } = await rpc.call("screens.stateToken", { project, instance: a, steps: [], mocks: [], seed: { local: { mine: "1" } } });
    const navigate = (port: number, route: string, site: string) => rawRequest(port, route, { headers: { host: `127.0.0.1:${port}`, "sec-fetch-mode": "navigate", "sec-fetch-site": site } });
    for (const site of ["cross-site", "same-site", "none"]) {
      await navigate(held, "/", site);
      await navigate(one, stateRoute("/", token!), site);
      await navigate(one, "/?__unframed_restore=abc", site);
    }
    expect(await bridgeOf(held)).not.toContain("t-6");
    expect((await write(held, { client: "held", seq: 0, set: [["held", "1"]], remove: [] })).status).toBe(404);
    expect(await bridgeOf(one)).toContain('[["token","t-6"]]');
    expect((await write(one, { client: "one", seq: 1, set: [["more", "1"]], remove: [] })).status).toBe(204);
  });
});

describe("the version of the localStorage a branch's Screens share", () => {
  it("names what the storage holds, so a change that comes back to an earlier state, or only touches a key and removes it, leaves the version where it was, while another storage holding the same keeps a version of its own", async () => {
    const storage = new SharedStorage();
    let seq = 0;
    const send = (set: Array<[string, string]>, remove: string[] = []) => storage.receive({ client: "screen", seq: seq++, set, remove });
    expect(storage.version()).toBeUndefined();
    await send([["token", "t-1"], ["theme", "dark"]]);
    const signedIn = storage.version();
    expect(signedIn).toBeDefined();
    await send([], ["token"]);
    expect(storage.version()).not.toBe(signedIn);
    await send([["token", "t-1"]]);
    expect(storage.version()).toBe(signedIn);
    await send([["lock", "1"]]);
    expect(storage.version()).not.toBe(signedIn);
    await send([], ["lock"]);
    expect(storage.version()).toBe(signedIn);
    const other = new SharedStorage();
    await other.receive({ client: "other", seq: 0, set: [["theme", "dark"], ["token", "t-1"]], remove: [] });
    expect(other.version()).toBeDefined();
    expect(other.version()).not.toBe(signedIn);
    storage.clear();
    expect(storage.version()).toBeUndefined();
  });

  it("counts every change apart from it, so one that comes back to an earlier state still shows, and a write that changes nothing does not", async () => {
    const storage = new SharedStorage();
    let seq = 0;
    const send = (set: Array<[string, string]>, remove: string[] = []) => storage.receive({ client: "screen", seq: seq++, set, remove });
    await send([["token", "t-1"]]);
    const before = storage.changes();
    const version = storage.version();
    await send([["lock", "1"]]);
    await send([], ["lock"]);
    expect(storage.version()).toBe(version);
    expect(storage.changes()).toBe(before + 2);
    await send([["token", "t-1"]], ["missing"]);
    expect(storage.changes()).toBe(before + 2);
    storage.clear();
    expect(storage.changes()).toBe(before + 3);
  });
});

describe("the writes a Screen sends", () => {
  it("are applied in the order the Screen sent them, whatever order they arrive in, and one older than a write already applied is dropped", { timeout: 40_000 }, async () => {
    const { rpc, project, a, portOf } = await twoLiveBranches();
    await putScreen(rpc, project, "shape:one", a, "a5");
    const one = await portOf(a, "shape:one");
    const second = write(one, { client: "c", seq: 1, set: [["token", "second"]], remove: [] });
    expect((await write(one, { client: "c", seq: 0, set: [["token", "first"], ["theme", "dark"]], remove: [] })).status).toBe(204);
    expect((await second).status).toBe(204);
    expect(await bridgeOf(one)).toContain('[["token","second"],["theme","dark"]]');
    expect((await write(one, { client: "c", seq: 1, set: [["token", "again"]], remove: [] })).status).toBe(204);
    expect((await write(one, { client: "c", seq: 0, set: [["token", "stale"]], remove: [] })).status).toBe(204);
    expect(await bridgeOf(one)).toContain('[["token","second"],["theme","dark"]]');
  });

  it("are answered only once applied, so a write held for an earlier one keeps its page waiting until the gap clears", { timeout: 40_000 }, async () => {
    const { rpc, project, a, portOf } = await twoLiveBranches();
    await putScreen(rpc, project, "shape:one", a, "a5");
    const one = await portOf(a, "shape:one");
    let answered = false;
    const second = write(one, { client: "held", seq: 1, set: [["token", "second"]], remove: [] }).then((response) => {
      answered = true;
      return response;
    });
    await new Promise((resolve) => setTimeout(resolve, ORDER_WAIT_MS / 2));
    expect(answered).toBe(false);
    expect((await write(one, { client: "held", seq: 0, set: [["theme", "dark"]], remove: [] })).status).toBe(204);
    expect((await second).status).toBe(204);
    expect(await bridgeOf(one)).toContain('[["theme","dark"],["token","second"]]');
  });

  it("are applied after a short wait when an earlier write never arrives, and a Screen's seed waits for them", { timeout: 40_000 }, async () => {
    const { rpc, project, a, portOf } = await twoLiveBranches();
    await putScreen(rpc, project, "shape:one", a, "a5");
    const one = await portOf(a, "shape:one");
    const started = Date.now();
    expect((await write(one, { client: "lost", seq: 2, set: [["token", "after-gap"]], remove: [] })).status).toBe(204);
    expect(await bridgeOf(one)).toContain('[["token","after-gap"]]');
    expect(Date.now() - started).toBeGreaterThanOrEqual(ORDER_WAIT_MS - 200);
    expect((await write(one, { client: "lost", seq: 3, set: [["token", "next"]], remove: [] })).status).toBe(204);
    expect(await bridgeOf(one)).toContain('[["token","next"]]');
  });
});

describe("the writes a Screen's page waits for before its stream connects", () => {
  it("are dropped once they pass a limit, and the stream then starts with the whole snapshot to reset to", { timeout: 60_000 }, async () => {
    const { rpc, project, a, portOf } = await twoLiveBranches();
    await putScreen(rpc, project, "shape:one", a, "a5");
    await putScreen(rpc, project, "shape:two", a, "a6");
    const [one, two] = await Promise.all([portOf(a, "shape:one"), portOf(a, "shape:two")]);
    const big = clientOf(await bridgeOf(two));
    const other = clientOf(await bridgeOf(two));
    const third = Math.ceil(RESERVATION_CHARS / 3);
    for (const [key, fill] of [["a", "x"], ["b", "y"], ["a", "z"], ["b", "w"]] as const) expect((await write(one, { client: "one", set: [[key, fill.repeat(third)]], remove: [] })).status).toBe(204);
    const reset = await eventsOf(two, big);
    const first = await reset.next();
    expect(first.type).toBe("reset");
    expect(first.data.map(([key, value]: [string, string]) => [key, value.slice(0, 1), value.length])).toEqual([["a", "z", third], ["b", "w", third]]);
    reset.close();

    const counted = await eventsOf(two, other);
    expect((await counted.next()).type).toBe("reset");
    counted.close();
  });

  it("drop when the count of writes passes its limit, and the oldest page's wait ends when too many pages wait at once", { timeout: 60_000 }, async () => {
    const { rpc, project, a, portOf } = await twoLiveBranches();
    await putScreen(rpc, project, "shape:one", a, "a5");
    await putScreen(rpc, project, "shape:two", a, "a6");
    const [one, two] = await Promise.all([portOf(a, "shape:one"), portOf(a, "shape:two")]);
    const counted = clientOf(await bridgeOf(two));
    for (let index = 0; index <= RESERVATION_WRITES; index += 1) await write(one, { client: "one", set: [["n", String(index)]], remove: [] });
    const stream = await eventsOf(two, counted);
    expect(await stream.next()).toEqual({ type: "reset", data: [["n", String(RESERVATION_WRITES)]] });
    stream.close();

    const oldest = clientOf(await bridgeOf(two));
    const newer: string[] = [];
    for (let index = 0; index < RESERVATIONS; index += 1) newer.push(clientOf(await bridgeOf(two)));
    await write(one, { client: "one", set: [["n", "last"]], remove: [] });
    const dropped = await eventsOf(two, oldest);
    expect((await dropped.next()).type).toBe("reset");
    dropped.close();
    const kept = await eventsOf(two, newer[0]!);
    expect(await kept.next()).toEqual({ type: "message", data: { set: [["n", "last"]], remove: [] } });
    kept.close();
  });

  it("starts with the whole snapshot for a stream that reconnects, so a page that lost its stream catches up", { timeout: 40_000 }, async () => {
    const { rpc, project, a, portOf } = await twoLiveBranches();
    await putScreen(rpc, project, "shape:one", a, "a5");
    await putScreen(rpc, project, "shape:two", a, "a6");
    const [one, two] = await Promise.all([portOf(a, "shape:one"), portOf(a, "shape:two")]);
    const client = clientOf(await bridgeOf(two));
    const first = await eventsOf(two, client);
    await write(one, { client: "one", set: [["token", "t-7"]], remove: [] });
    expect((await first.next()).data).toEqual({ set: [["token", "t-7"]], remove: [] });
    first.close();
    await write(one, { client: "one", set: [["theme", "dark"]], remove: [] });
    const again = await eventsOf(two, client);
    expect(await again.next()).toEqual({ type: "reset", data: [["token", "t-7"], ["theme", "dark"]] });
    again.close();
  });
});
