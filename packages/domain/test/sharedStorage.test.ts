import { describe, expect, it } from "vitest";
import { applyStorageWrite, sharesStorage, STORAGE_EVENTS_PATH, STORAGE_PATH, storageSeedSource, storageSyncSource, storageWriteOf } from "../src/index.ts";

const entries = (...pairs: Array<[string, string]>) => new Map(pairs);

class FakeStorage {
  readonly items = new Map<string, string>();
  get length() {
    return this.items.size;
  }
  key(index: number) {
    return [...this.items.keys()][index] ?? null;
  }
  getItem(key: string) {
    return this.items.get(key) ?? null;
  }
  setItem(key: string, value: string) {
    this.items.set(key, String(value));
  }
  removeItem(key: string) {
    this.items.delete(key);
  }
  clear() {
    this.items.clear();
  }
}

const fakeWindow = (items: Record<string, string>, extra: Record<string, unknown> = {}) => {
  class Storage extends FakeStorage {}
  const localStorage = new Storage();
  const sessionStorage = new Storage();
  for (const [key, value] of Object.entries(items)) localStorage.items.set(key, value);
  const posts: any[] = [];
  const dispatched: any[] = [];
  const sources: any[] = [];
  const listeners = new Map<string, () => void>();
  const microtasks: Array<() => void> = [];
  class EventSource {
    onmessage: ((event: { data: string }) => void) | undefined;
    readonly url: string;
    constructor(url: string) {
      this.url = url;
      sources.push(this);
    }
  }
  class StorageEvent {
    readonly type: string;
    readonly init: Record<string, unknown>;
    constructor(type: string, init: Record<string, unknown>) {
      this.type = type;
      this.init = init;
    }
  }
  const win = {
    Storage,
    localStorage,
    sessionStorage,
    EventSource,
    StorageEvent,
    location: { href: "http://127.0.0.1:4200/app" },
    fetch: (url: string, init: { body: string; keepalive: boolean }) => {
      posts.push({ url, body: JSON.parse(init.body), keepalive: init.keepalive });
      return Promise.resolve();
    },
    queueMicrotask: (run: () => void) => microtasks.push(run),
    addEventListener: (name: string, run: () => void) => listeners.set(name, run),
    dispatchEvent: (event: unknown) => dispatched.push(event),
    ...extra,
  };
  const settle = () => {
    while (microtasks.length > 0) microtasks.shift()!();
  };
  return { win, localStorage, sessionStorage, posts, dispatched, sources, listeners, settle };
};

const run = (source: string, win: unknown) => new Function("window", source)(win);

describe("the snapshot of localStorage a branch's Screens share", () => {
  it("applies a Screen's writes and removals and reports only what changed", () => {
    const { next, applied } = applyStorageWrite(entries(["token", "a"], ["theme", "dark"]), { set: [["token", "b"], ["theme", "dark"], ["new", "1"]], remove: ["missing"] });
    expect([...next]).toEqual([["token", "b"], ["theme", "dark"], ["new", "1"]]);
    expect(applied).toEqual({ set: [["token", "b"], ["new", "1"]], remove: [] });
    expect(applyStorageWrite(next, { set: [], remove: ["token"] }).applied).toEqual({ set: [], remove: ["token"] });
    expect(applyStorageWrite(entries(["token", "a"]), { set: [["token", "a"]], remove: ["token"] }).applied).toEqual({ set: [], remove: [] });
  });

  it("keeps the snapshot under its cap: a value that would pass it is not shared, and an older copy of that key leaves the snapshot", () => {
    const { next, applied } = applyStorageWrite(entries(["token", "abc"], ["big", "old"]), { set: [["big", "x".repeat(20)], ["small", "1"]], remove: [] }, 20);
    expect([...next]).toEqual([["token", "abc"], ["small", "1"]]);
    expect(applied).toEqual({ set: [["small", "1"]], remove: ["big"] });
    expect(applyStorageWrite(entries(), { set: [["k", "x".repeat(19)]], remove: [] }, 20).applied.set).toEqual([["k", "x".repeat(19)]]);
    expect(applyStorageWrite(entries(), { set: [["k", "x".repeat(20)]], remove: [] }, 20).applied.set).toEqual([]);
  });

  it("reads only a well formed write from a Screen", () => {
    expect(storageWriteOf({ client: "c", set: [["a", "1"]], remove: ["b"] })).toEqual({ client: "c", set: [["a", "1"]], remove: ["b"] });
    for (const bad of [null, "x", { set: [], remove: [] }, { client: "", set: [], remove: [] }, { client: "c", set: [["a", 1]], remove: [] }, { client: "c", set: [], remove: [2] }, { client: "c", set: {}, remove: [] }]) {
      expect(storageWriteOf(bad)).toBeUndefined();
    }
  });

  it("shares the snapshot only with the Screen's own page, never with a script another site loads", () => {
    expect(sharesStorage({ "sec-fetch-site": "same-origin" })).toBe(true);
    for (const site of ["cross-site", "same-site", "none", undefined]) expect(sharesStorage({ "sec-fetch-site": site })).toBe(false);
  });
});

describe("the bridge's part of the shared localStorage", () => {
  it("makes the page's localStorage match the snapshot before the page's own scripts run, keys like __proto__ included", () => {
    const { win, localStorage, sessionStorage } = fakeWindow({ stale: "1", token: "old" });
    sessionStorage.items.set("tab", "1");
    run(storageSeedSource([["token", "new"], ["__proto__", "p"], ["a</script>", "b"]]), win);
    expect([...localStorage.items].sort()).toEqual([["__proto__", "p"], ["a</script>", "b"], ["token", "new"]]);
    expect([...sessionStorage.items]).toEqual([["tab", "1"]]);
    expect(storageSeedSource([["a</script>", "b"]])).not.toContain("</script>");
    expect(() => run(storageSeedSource([["a", "b"]]), { get localStorage() { throw new Error("denied"); } })).not.toThrow();
  });

  it("sends the page's own writes back in one batch, leaves sessionStorage alone, and catches a property write on pagehide", () => {
    const { win, localStorage, sessionStorage, posts, sources, listeners, settle } = fakeWindow({ seeded: "1" });
    run(storageSyncSource(), win);
    localStorage.setItem("token", "t");
    localStorage.setItem("theme", "dark");
    localStorage.removeItem("seeded");
    sessionStorage.setItem("tab", "1");
    settle();
    expect(posts).toHaveLength(1);
    expect(posts[0]).toMatchObject({ url: STORAGE_PATH, keepalive: true, body: { set: [["token", "t"], ["theme", "dark"]], remove: ["seeded"] } });
    const client = posts[0].body.client;
    expect(sources[0].url).toBe(`${STORAGE_EVENTS_PATH}?client=${encodeURIComponent(client)}`);
    sessionStorage.setItem("other", "2");
    settle();
    expect(posts).toHaveLength(1);
    localStorage.items.set("direct", "x");
    listeners.get("pagehide")!();
    expect(posts[1].body).toMatchObject({ client, set: [["direct", "x"]], remove: [] });
    localStorage.clear();
    settle();
    expect(posts[2].body.remove.sort()).toEqual(["direct", "theme", "token"]);
  });

  it("takes another Screen's change as a browser takes one from another tab: it fires storage events and does not send it back", () => {
    const { win, localStorage, posts, dispatched, sources, settle } = fakeWindow({ token: "old" });
    run(storageSyncSource(), win);
    sources[0].onmessage({ data: JSON.stringify({ set: [["token", "new"], ["same", "1"]], remove: ["gone"] }) });
    localStorage.items.set("same", "1");
    sources[0].onmessage({ data: JSON.stringify({ set: [["same", "1"]], remove: [] }) });
    sources[0].onmessage({ data: "not json" });
    settle();
    expect(localStorage.getItem("token")).toBe("new");
    expect(dispatched.map((event) => [event.type, event.init.key, event.init.oldValue, event.init.newValue, event.init.storageArea === localStorage])).toEqual([
      ["storage", "token", "old", "new", true],
      ["storage", "same", null, "1", true],
    ]);
    expect(posts).toEqual([]);
  });

  it("keeps a Screen that shows a saved state out of the sharing: it neither sends its writes nor takes others'", () => {
    for (const extra of [{ __unframedScreenState: { steps: [] } }, { __unframedRestore: { local: {} } }]) {
      const { win, localStorage, posts, sources, settle } = fakeWindow({}, extra);
      run(storageSyncSource(), win);
      localStorage.setItem("token", "t");
      settle();
      expect(posts).toEqual([]);
      expect(sources).toEqual([]);
    }
  });

  it("sends a batch too large for keepalive as an ordinary request", () => {
    const { win, localStorage, posts, settle } = fakeWindow({});
    run(storageSyncSource(), win);
    localStorage.setItem("big", "x".repeat(70_000));
    settle();
    expect(posts[0].keepalive).toBe(false);
  });
});
