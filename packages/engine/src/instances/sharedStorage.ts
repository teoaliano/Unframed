import { isEmptyWrite, StorageSnapshot, type ClientStorageWrite, type StorageEntries, type StorageWrite } from "@unframed/domain";

const RESERVATION_MS = 60_000;

export class SharedStorage {
  private entries = new StorageSnapshot();
  private readonly listeners = new Map<string, Set<(write: StorageWrite) => void>>();
  private readonly writing = new Set<Promise<unknown>>();
  private readonly reserved = new Map<string, StorageWrite[]>();

  snapshot(): StorageEntries {
    return this.entries.entries();
  }

  write(write: ClientStorageWrite): void {
    const applied = this.entries.apply(write);
    this.supersede(write);
    if (isEmptyWrite(applied)) return;
    for (const [client, queue] of this.reserved) if (client !== write.client) queue.push(applied);
    for (const [client, listeners] of this.listeners) if (client !== write.client) for (const listener of listeners) listener(applied);
  }

  private supersede(write: ClientStorageWrite): void {
    const queue = this.reserved.get(write.client);
    if (queue === undefined) return;
    const own = new Set([...write.set.map(([key]) => key), ...write.remove]);
    const kept = queue.map((each) => ({ set: each.set.filter(([key]) => !own.has(key)), remove: each.remove.filter((key) => !own.has(key)) })).filter((each) => !isEmptyWrite(each));
    queue.splice(0, queue.length, ...kept);
  }

  reserve(client: string): void {
    const queue: StorageWrite[] = [];
    this.reserved.set(client, queue);
    setTimeout(() => {
      if (this.reserved.get(client) === queue) this.reserved.delete(client);
    }, RESERVATION_MS).unref();
  }

  subscribe(client: string, listener: (write: StorageWrite) => void): () => void {
    for (const write of this.reserved.get(client) ?? []) listener(write);
    this.reserved.delete(client);
    const listeners = this.listeners.get(client) ?? new Set();
    listeners.add(listener);
    this.listeners.set(client, listeners);
    return () => {
      listeners.delete(listener);
      if (listeners.size === 0 && this.listeners.get(client) === listeners) this.listeners.delete(client);
    };
  }

  track(writing: Promise<unknown>): void {
    this.writing.add(writing);
    const done = () => void this.writing.delete(writing);
    writing.then(done, done);
  }

  settled(): Promise<unknown> {
    return Promise.allSettled([...this.writing]);
  }

  clear(): void {
    this.entries = new StorageSnapshot();
  }
}
