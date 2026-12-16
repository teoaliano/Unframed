import { applyStorageWrite, isEmptyWrite, type ClientStorageWrite, type StorageEntries, type StorageWrite } from "@unframed/domain";

export class SharedStorage {
  private entries = new Map<string, string>();
  private readonly listeners = new Map<string, Set<(write: StorageWrite) => void>>();
  private readonly writing = new Set<Promise<unknown>>();

  snapshot(): StorageEntries {
    return [...this.entries];
  }

  write(write: ClientStorageWrite): void {
    const { next, applied } = applyStorageWrite(this.entries, write);
    this.entries = next;
    if (isEmptyWrite(applied)) return;
    for (const [client, listeners] of this.listeners) if (client !== write.client) for (const listener of listeners) listener(applied);
  }

  subscribe(client: string, listener: (write: StorageWrite) => void): () => void {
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
    this.entries = new Map();
  }
}
