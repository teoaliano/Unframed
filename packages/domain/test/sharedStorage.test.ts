import { describe, expect, it } from "vitest";
import { sharesStorage, StorageSnapshot, STORAGE_EVENTS_PATH, STORAGE_PATH, storageSeedSource, storageSyncSource, storageWriteOf } from "../src/index.ts";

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

const withNamedItems = <T extends FakeStorage>(storage: T): T & { [key: string]: any } =>
  new Proxy(storage, {
    get: (target, key, receiver) => (typeof key !== "string" || key in target ? Reflect.get(target, key, receiver) : target.getItem(key) ?? undefined),
    set: (target, key, value) => {
      if (typeof key !== "string" || key in target) return Reflect.set(target, key, value);
      target.setItem(key, value);
      return true;
    },
    deleteProperty: (target, key) => {
      if (typeof key === "string") target.removeItem(key);
      return true;
    },
    defineProperty: (target, key, descriptor) => {
      if (typeof key !== "string" || key in target) return Reflect.defineProperty(target, key, descriptor);
      target.setItem(key, descriptor.value);
      return true;
    },
  });

const fakeWindow = (items: Record<string, string>, readyState = "complete") => {
  class Storage extends FakeStorage {}
  const localStorage = withNamedItems(new Storage());
  const sessionStorage = new Storage();
  for (const [key, value] of Object.entries(items)) localStorage.items.set(key, value);
  const posts: any[] = [];
  const dispatched: any[] = [];
  const sources: any[] = [];
  const listeners = new Map<string, () => void>();
  const microtasks: Array<() => void> = [];
  const timers: Array<{ readonly run: () => void; readonly ms: number }> = [];
  class EventSource {
    onmessage: ((event: { data: string }) => void) | undefined;
    readonly named = new Map<string, (event: { data: string }) => void>();
    readonly url: string;
    addEventListener(name: string, run: (event: { data: string }) => void) {
      this.named.set(name, run);
    }
    constructor(url: string) {
      this.url = url;
      sources.push(this);
    }
  }
  class StorageEvent {
    readonly type: string;
    readonly init: Record<string, unknown>;
    readonly storageArea: unknown;
    constructor(type: string, init: Record<string, unknown>) {
      this.type = type;
      this.init = init;
      this.storageArea = init.storageArea;
    }
  }
  const win = {
    Storage,
    localStorage,
    sessionStorage,
    EventSource,
    StorageEvent,
    location: { href: "http://127.0.0.1:4200/app" },
    fetch: (url: string, init: { body: string; keepalive: boolean }) => new Promise<void>((resolve) => posts.push({ url, body: JSON.parse(init.body), keepalive: init.keepalive, resolve })),
    document: { readyState },
    setTimeout: (run: () => void, ms: number) => timers.push({ run, ms }),
    queueMicrotask: (run: () => void) => microtasks.push(run),
    addEventListener: (name: string, run: () => void) => listeners.set(name, run),
    dispatchEvent: (event: unknown) => dispatched.push(event),
  };
  const settle = () => {
    while (microtasks.length > 0) microtasks.shift()!();
  };
  return { win, localStorage, sessionStorage, posts, dispatched, sources, listeners, timers, settle };
};

const run = (source: string, win: unknown) => new Function("window", source)(win);

describe("the snapshot of localStorage a branch's Screens share", () => {
  it("applies a Screen's writes and removals and reports only what changed", () => {
    const snapshot = new StorageSnapshot([["token", "a"], ["theme", "dark"]]);
    expect(snapshot.apply({ set: [["token", "b"], ["theme", "dark"], ["new", "1"]], remove: ["missing"] })).toEqual({ set: [["token", "b"], ["new", "1"]], remove: [] });
    expect(snapshot.entries()).toEqual([["token", "b"], ["theme", "dark"], ["new", "1"]]);
    expect(snapshot.apply({ set: [], remove: ["token"] })).toEqual({ set: [], remove: ["token"] });
    expect(new StorageSnapshot([["token", "a"]]).apply({ set: [["token", "a"]], remove: ["token"] })).toEqual({ set: [], remove: [] });
  });

  it("keeps the snapshot under its cap: a value that would pass it is not shared, and an older copy of that key leaves the snapshot", () => {
    const snapshot = new StorageSnapshot([["token", "abc"], ["big", "old"]]);
    expect(snapshot.apply({ set: [["big", "x".repeat(20)], ["small", "1"]], remove: [] }, 20)).toEqual({ set: [["small", "1"]], remove: ["big"] });
    expect(snapshot.entries()).toEqual([["token", "abc"], ["small", "1"]]);
    expect(new StorageSnapshot().apply({ set: [["k", "x".repeat(19)]], remove: [] }, 20).set).toEqual([["k", "x".repeat(19)]]);
    expect(new StorageSnapshot().apply({ set: [["k", "x".repeat(20)]], remove: [] }, 20).set).toEqual([]);
  });

  it("reads only a well formed write from a Screen", () => {
    expect(storageWriteOf({ client: "c", seq: 3, set: [["a", "1"]], remove: ["b"] })).toEqual({ client: "c", seq: 3, set: [["a", "1"]], remove: ["b"] });
    const bad = [null, "x", { seq: 0, set: [], remove: [] }, { client: "", seq: 0, set: [], remove: [] }, { client: "c", set: [], remove: [] }, { client: "c", seq: -1, set: [], remove: [] }, { client: "c", seq: 1.5, set: [], remove: [] }, { client: "c", seq: "1", set: [], remove: [] }];
    for (const each of [...bad, { client: "c", seq: 0, set: [["a", 1]], remove: [] }, { client: "c", seq: 0, set: [], remove: [2] }, { client: "c", seq: 0, set: {}, remove: [] }]) {
      expect(storageWriteOf(each)).toBeUndefined();
    }
  });

  it("shares the snapshot only with the Screen's own page, never with a script another site loads", () => {
    expect(sharesStorage("same-origin")).toBe(true);
    for (const site of ["cross-site", "same-site", "none", undefined]) expect(sharesStorage(site)).toBe(false);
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
    run(storageSyncSource("client-1"), win);
    localStorage.setItem("token", "t");
    localStorage.setItem("theme", "dark");
    localStorage.removeItem("seeded");
    sessionStorage.setItem("tab", "1");
    settle();
    expect(posts).toHaveLength(1);
    expect(posts[0]).toMatchObject({ url: STORAGE_PATH, keepalive: true, body: { seq: 0, set: [["token", "t"], ["theme", "dark"]], remove: ["seeded"] } });
    const client = "client-1";
    expect(posts[0].body.client).toBe(client);
    expect(sources[0].url).toBe(`${STORAGE_EVENTS_PATH}?client=${encodeURIComponent(client)}`);
    sessionStorage.setItem("other", "2");
    settle();
    expect(posts).toHaveLength(1);
    localStorage.items.set("direct", "x");
    listeners.get("pagehide")!();
    expect(posts[1].body).toMatchObject({ client, seq: 1, set: [["direct", "x"]], remove: [] });
    localStorage.clear();
    settle();
    expect(posts[2].body.remove.sort()).toEqual(["direct", "theme", "token"]);
  });

  it("reads only the keys a task wrote, not the whole store, and still sees a key added by a property write", () => {
    const stored = Object.fromEntries(Array.from({ length: 500 }, (_, index) => [`key${index}`, "x"]));
    const { win, localStorage, posts, settle } = fakeWindow(stored);
    run(storageSyncSource("client-1"), win);
    let reads = 0;
    const getItem = localStorage.getItem.bind(localStorage);
    localStorage.getItem = (key: string) => {
      reads += 1;
      return getItem(key);
    };
    localStorage.setItem("key7", "y");
    localStorage.setItem("key7", "z");
    localStorage.removeItem("key9");
    settle();
    expect(posts[0].body).toMatchObject({ set: [["key7", "z"]], remove: ["key9"] });
    expect(reads).toBeLessThan(5);
    localStorage.items.set("direct", "1");
    localStorage.setItem("other", "2");
    settle();
    expect(posts[1].body.set.sort()).toEqual([["direct", "1"], ["other", "2"]]);
    expect(posts[1].body.remove).toEqual([]);
  });

  it("takes another Screen's change as a browser takes one from another tab: it fires storage events and does not send it back", () => {
    const { win, localStorage, posts, dispatched, sources, settle } = fakeWindow({ token: "old" });
    run(storageSyncSource("client-1"), win);
    sources[0].onmessage({ data: JSON.stringify({ set: [["token", "new"], ["same", "1"]], remove: ["gone"] }) });
    localStorage.items.set("same", "1");
    sources[0].onmessage({ data: JSON.stringify({ set: [["same", "1"]], remove: [] }) });
    sources[0].onmessage({ data: "not json" });
    settle();
    expect(localStorage.getItem("token")).toBe("new");
    expect(dispatched.every((event) => event.storageArea === win.localStorage)).toBe(true);
    expect(dispatched.map((event) => [event.type, event.init.key, event.init.oldValue, event.init.newValue, event.init.storageArea === localStorage])).toEqual([
      ["storage", "token", "old", "new", true],
      ["storage", "same", null, "1", true],
    ]);
    expect(posts).toEqual([]);
  });

  it("holds its event connection back until the page has loaded, so it does not take one of the page's connections while the page loads, and opens it at the latest after a limit", () => {
    const loaded = fakeWindow({}, "loading");
    run(storageSyncSource("client-1"), loaded.win);
    expect(loaded.sources).toHaveLength(0);
    loaded.listeners.get("load")!();
    expect(loaded.sources).toHaveLength(1);
    loaded.timers[0]!.run();
    expect(loaded.sources).toHaveLength(1);

    const slow = fakeWindow({}, "loading");
    run(storageSyncSource("client-2"), slow.win);
    expect(slow.timers[0]!.ms).toBeLessThan(60_000);
    slow.timers[0]!.run();
    expect(slow.sources).toHaveLength(1);
    slow.listeners.get("load")!();
    expect(slow.sources).toHaveLength(1);
  });

  it("sends a batch too large for keepalive as an ordinary request", () => {
    const { win, localStorage, posts, settle } = fakeWindow({});
    run(storageSyncSource("client-1"), win);
    localStorage.setItem("big", "x".repeat(70_000));
    settle();
    expect(posts[0].keepalive).toBe(false);
  });

  it("catches a write or delete made with a property, in the same batch as the page's method calls, and numbers each batch in the order it is sent", () => {
    const { win, posts, settle } = fakeWindow({ seeded: "1", gone: "1" });
    run(storageSyncSource("client-1"), win);
    win.localStorage.token = "t";
    delete win.localStorage.gone;
    win.localStorage.seeded = "2";
    settle();
    expect(posts.map((post) => post.body)).toEqual([{ client: "client-1", seq: 0, set: [["token", "t"], ["seeded", "2"]], remove: ["gone"] }]);
    Object.defineProperty(win.localStorage, "theme", { value: "dark", configurable: true, enumerable: true, writable: true });
    settle();
    win.localStorage.setItem("token", "u");
    settle();
    expect(posts.slice(1).map((post) => post.body)).toEqual([
      { client: "client-1", seq: 1, set: [["theme", "dark"]], remove: [] },
      { client: "client-1", seq: 2, set: [["token", "u"]], remove: [] },
    ]);
  });

  it("leaves the page's localStorage working as before: one object, its methods, Storage's own methods called on it, and storage events that name it", () => {
    const { win, posts, sources, settle } = fakeWindow({ a: "1" });
    const Storage = win.Storage;
    run(storageSyncSource("client-1"), win);
    const storage = win.localStorage;
    expect(win.localStorage).toBe(storage);
    expect(storage.getItem).toBe(storage.getItem);
    expect(storage.getItem).toBe(Storage.prototype.getItem);
    expect(storage.setItem).toBe(Storage.prototype.setItem);
    expect(storage instanceof Storage).toBe(true);
    expect(storage.constructor).toBe(Storage);
    expect(storage.length).toBe(1);
    expect(storage.a).toBe("1");
    expect(Storage.prototype.getItem.call(storage, "a")).toBe("1");
    expect(Storage.prototype.key.call(storage, 0)).toBe("a");
    Storage.prototype.setItem.call(storage, "b", "2");
    settle();
    expect(posts[0].body.set).toEqual([["b", "2"]]);
    sources[0].onmessage({ data: JSON.stringify({ set: [["c", "3"]], remove: [] }) });
    expect(storage.getItem("c")).toBe("3");
  });

  it("resets the page to the whole snapshot when the stream starts with one, keeping a key whose own write has not landed yet", async () => {
    const { win, localStorage, posts, dispatched, sources, settle } = fakeWindow({ token: "old", local: "1", mine: "x" });
    run(storageSyncSource("client-1"), win);
    win.localStorage.setItem("mine", "y");
    settle();
    sources[0].named.get("reset")!({ data: JSON.stringify([["token", "new"], ["mine", "engine"], ["added", "1"]]) });
    expect(Object.fromEntries(localStorage.items)).toEqual({ token: "new", mine: "y", added: "1" });
    expect(dispatched.map((event) => [event.init.key, event.init.newValue])).toEqual([
      ["local", null],
      ["token", "new"],
      ["added", "1"],
    ]);
    posts[0].resolve();
    await new Promise((resolve) => setTimeout(resolve, 0));
    sources[0].named.get("reset")!({ data: JSON.stringify([["token", "new"], ["mine", "engine"]]) });
    expect(Object.fromEntries(localStorage.items)).toEqual({ token: "new", mine: "engine" });
    sources[0].named.get("reset")!({ data: "not json" });
    settle();
    expect(posts).toHaveLength(1);
  });
});
