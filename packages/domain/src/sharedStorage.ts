import { scriptJson } from "./scriptJson.ts";

export const STORAGE_PATH = "/__unframed/storage";
export const STORAGE_EVENTS_PATH = "/__unframed/storage/events";
export const SHARED_STORAGE_LIMIT = 1_000_000;
export const STORAGE_BODY_LIMIT = 8_000_000;
const KEEPALIVE_LIMIT = 60_000;
const OPEN_LIMIT_MS = 15_000;

export type StorageEntries = ReadonlyArray<readonly [string, string]>;

export interface StorageWrite {
  readonly set: StorageEntries;
  readonly remove: ReadonlyArray<string>;
}

export interface ClientStorageWrite extends StorageWrite {
  readonly client: string;
}

const isString = (value: unknown): value is string => typeof value === "string";

const isEntry = (value: unknown): value is readonly [string, string] => Array.isArray(value) && value.length === 2 && isString(value[0]) && isString(value[1]);

export const storageWriteOf = (value: unknown): ClientStorageWrite | undefined => {
  const raw = value as { client?: unknown; set?: unknown; remove?: unknown } | null;
  if (typeof raw !== "object" || raw === null || !isString(raw.client) || raw.client === "") return undefined;
  if (!Array.isArray(raw.set) || !raw.set.every(isEntry) || !Array.isArray(raw.remove) || !raw.remove.every(isString)) return undefined;
  return { client: raw.client, set: raw.set, remove: raw.remove };
};

export class StorageSnapshot {
  private readonly values = new Map<string, string>();
  private size = 0;

  constructor(entries: StorageEntries = []) {
    for (const [key, value] of entries) {
      this.values.set(key, value);
      this.size += key.length + value.length;
    }
  }

  entries(): StorageEntries {
    return [...this.values];
  }

  apply(write: StorageWrite, limit: number = SHARED_STORAGE_LIMIT): StorageWrite {
    const before = new Map<string, string | undefined>();
    const touch = (key: string) => {
      if (!before.has(key)) before.set(key, this.values.get(key));
    };
    const drop = (key: string) => {
      const old = this.values.get(key);
      if (old === undefined) return;
      this.values.delete(key);
      this.size -= key.length + old.length;
    };
    for (const key of write.remove) {
      touch(key);
      drop(key);
    }
    for (const [key, value] of write.set) {
      touch(key);
      const old = this.values.get(key);
      if (old === value) continue;
      const grown = this.size - (old === undefined ? 0 : key.length + old.length) + key.length + value.length;
      if (grown > limit) {
        drop(key);
        continue;
      }
      this.values.set(key, value);
      this.size = grown;
    }
    const set: Array<[string, string]> = [];
    const remove: string[] = [];
    for (const [key, old] of before) {
      const now = this.values.get(key);
      if (now === old) continue;
      if (now === undefined) remove.push(key);
      else set.push([key, now]);
    }
    return { set, remove };
  }
}

export const isEmptyWrite = (write: StorageWrite): boolean => write.set.length === 0 && write.remove.length === 0;

export const sharesStorage = (fetchSite: string | undefined): boolean => fetchSite === "same-origin";

function seedSharedStorage(win: any, entries: ReadonlyArray<readonly [string, string]>): void {
  let store: any;
  try {
    store = win.localStorage;
  } catch {
    return;
  }
  if (!store) return;
  const wanted = new Map(entries);
  try {
    for (let index = store.length - 1; index >= 0; index -= 1) {
      const key = store.key(index);
      if (key !== null && !wanted.has(key)) store.removeItem(key);
    }
    for (const [key, value] of wanted) if (store.getItem(key) !== value) store.setItem(key, value);
  } catch {
    return;
  }
}

function syncSharedStorage(win: any, config: { readonly path: string; readonly events: string; readonly keepalive: number; readonly openLimit: number; readonly client: string }): void {
  let store: any;
  try {
    store = win.localStorage;
  } catch {
    return;
  }
  const proto = win.Storage?.prototype;
  if (!store || !proto || typeof win.fetch !== "function") return;
  const realFetch = win.fetch.bind(win);
  const setItem = proto.setItem;
  const removeItem = proto.removeItem;
  const client = config.client;
  const read = (): Map<string, string> => {
    const out = new Map<string, string>();
    for (let index = 0; index < store.length; index += 1) {
      const key = store.key(index);
      if (key !== null) out.set(key, store.getItem(key));
    }
    return out;
  };
  const mirror = read();
  const touched = new Set<string>();
  let everything = false;
  let queued = false;
  const flush = () => {
    queued = false;
    const set: Array<[string, string]> = [];
    const remove: string[] = [];
    const sweep = () => {
      const now = read();
      for (const [key, value] of now) if (mirror.get(key) !== value) set.push([key, value]);
      for (const key of mirror.keys()) if (!now.has(key)) remove.push(key);
      mirror.clear();
      for (const [key, value] of now) mirror.set(key, value);
    };
    if (everything) sweep();
    else {
      for (const key of touched) {
        const value = store.getItem(key);
        if (value === null) {
          if (mirror.delete(key)) remove.push(key);
        } else if (mirror.get(key) !== value) {
          set.push([key, value]);
          mirror.set(key, value);
        }
      }
      if (store.length !== mirror.size) sweep();
    }
    touched.clear();
    everything = false;
    if (set.length === 0 && remove.length === 0) return;
    const body = JSON.stringify({ client, set, remove });
    realFetch(config.path, { method: "POST", headers: { "content-type": "application/json" }, body, keepalive: body.length < config.keepalive }).catch(() => undefined);
  };
  const schedule = () => {
    if (queued) return;
    queued = true;
    win.queueMicrotask(flush);
  };
  for (const name of ["setItem", "removeItem", "clear"]) {
    const original = proto[name];
    proto[name] = function (this: unknown, ...args: unknown[]) {
      const result = original.apply(this, args);
      if (this === store) {
        if (name === "clear") everything = true;
        else touched.add(String(args[0]));
        schedule();
      }
      return result;
    };
  }
  win.addEventListener("pagehide", () => {
    everything = true;
    flush();
  });
  if (typeof win.EventSource !== "function") return;
  const apply = (key: string, value: string | null) => {
    const old = store.getItem(key);
    if (old === value) return;
    try {
      if (value === null) removeItem.call(store, key);
      else setItem.call(store, key, value);
    } catch {
      return;
    }
    if (value === null) mirror.delete(key);
    else mirror.set(key, value);
    win.dispatchEvent(new win.StorageEvent("storage", { key, oldValue: old, newValue: value, url: win.location.href, storageArea: store }));
  };
  let events: any;
  const open = () => {
    if (events) return;
    events = new win.EventSource(`${config.events}?client=${encodeURIComponent(client)}`);
    events.onmessage = (event: { data: string }) => {
      let change: any;
      try {
        change = JSON.parse(event.data);
      } catch {
        return;
      }
      for (const entry of Array.isArray(change?.set) ? change.set : []) if (Array.isArray(entry) && typeof entry[0] === "string" && typeof entry[1] === "string") apply(entry[0], entry[1]);
      for (const key of Array.isArray(change?.remove) ? change.remove : []) if (typeof key === "string") apply(key, null);
    };
  };
  if (win.document?.readyState === "complete") {
    open();
    return;
  }
  win.addEventListener("load", open);
  if (typeof win.setTimeout === "function") win.setTimeout(open, config.openLimit);
}

export const storageSeedSource = (entries: StorageEntries): string => `(${seedSharedStorage.toString()})(window, ${scriptJson(entries)});\n`;

export const storageSyncSource = (client: string): string =>
  `(${syncSharedStorage.toString()})(window, ${JSON.stringify({ path: STORAGE_PATH, events: STORAGE_EVENTS_PATH, keepalive: KEEPALIVE_LIMIT, openLimit: OPEN_LIMIT_MS, client })});\n`;

export const storageEventText = (write: StorageWrite): string => `data: ${JSON.stringify(write)}\n\n`;
