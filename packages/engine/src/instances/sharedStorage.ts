import { createHmac, randomBytes, randomUUID } from "node:crypto";
import { isEmptyWrite, SHARED_STORAGE_LIMIT, StorageSnapshot, writeChars, type ClientStorageWrite, type StorageEntries, type StorageWrite } from "@unframed/domain";

const RESERVATION_MS = 60_000;
export const RESERVATIONS = 32;
export const RESERVATION_WRITES = 256;
export const RESERVATION_CHARS = SHARED_STORAGE_LIMIT;
export const ORDER_WAIT_MS = 2_000;
const ORDERED_CLIENTS = 256;
const HELD_WRITES = 64;
const HELD_CHARS = 2 * SHARED_STORAGE_LIMIT;

export type SharedStorageEvent = { readonly kind: "write"; readonly write: StorageWrite } | { readonly kind: "reset"; readonly entries: StorageEntries };

interface Reservation {
  readonly writes: StorageWrite[];
  chars: number;
  readonly timer: NodeJS.Timeout;
}

interface Held {
  readonly write: ClientStorageWrite;
  readonly answer: () => void;
}

interface Order {
  next: number;
  readonly held: Map<number, Held>;
  timer: NodeJS.Timeout | undefined;
  done: (() => void) | undefined;
}

const digestOf = (key: Buffer, entries: StorageEntries): string =>
  createHmac("sha256", key)
    .update(JSON.stringify([...entries].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))))
    .digest("hex");

export class SharedStorage {
  private readonly key = randomBytes(32);
  private digest: string | undefined;
  private changeCount = 0;
  private readonly changed: () => void;
  private entries = new StorageSnapshot();
  private readonly listeners = new Map<string, Set<(event: SharedStorageEvent) => void>>();
  private readonly writing = new Set<Promise<unknown>>();
  private readonly reserved = new Map<string, Reservation>();
  private readonly orders = new Map<string, Order>();
  private heldWrites = 0;
  private heldChars = 0;

  constructor(changed: () => void = () => undefined) {
    this.changed = changed;
  }

  version(): string | undefined {
    if (this.entries.isEmpty()) return undefined;
    this.digest ??= digestOf(this.key, this.entries.entries());
    return this.digest;
  }

  changes(): number {
    return this.changeCount;
  }

  snapshot(): StorageEntries {
    return this.entries.entries();
  }

  receive(write: ClientStorageWrite): Promise<void> {
    const order = this.orderOf(write.client);
    if (write.seq < order.next || order.held.has(write.seq)) return Promise.resolve();
    const answered = new Promise<void>((answer) => order.held.set(write.seq, { write, answer }));
    this.heldWrites += 1;
    this.heldChars += writeChars(write);
    this.drain(order);
    while (order.held.size > 0 && (this.heldWrites > HELD_WRITES || this.heldChars > HELD_CHARS)) this.skipGap(order);
    return answered;
  }

  private orderOf(client: string): Order {
    const known = this.orders.get(client);
    if (known !== undefined) {
      this.orders.delete(client);
      this.orders.set(client, known);
      return known;
    }
    const order: Order = { next: 0, held: new Map(), timer: undefined, done: undefined };
    this.orders.set(client, order);
    for (const [oldest, dropped] of this.orders) {
      if (this.orders.size <= ORDERED_CLIENTS) break;
      while (dropped.held.size > 0) this.skipGap(dropped);
      this.orders.delete(oldest);
    }
    return order;
  }

  private drain(order: Order): void {
    for (let held = order.held.get(order.next); held !== undefined; held = order.held.get(order.next)) {
      order.held.delete(order.next);
      order.next += 1;
      this.heldWrites -= 1;
      this.heldChars -= writeChars(held.write);
      this.apply(held.write);
      held.answer();
    }
    if (order.held.size === 0) {
      clearTimeout(order.timer);
      order.timer = undefined;
      order.done?.();
      order.done = undefined;
      return;
    }
    order.timer ??= setTimeout(() => {
      order.timer = undefined;
      this.skipGap(order);
    }, ORDER_WAIT_MS).unref();
    if (order.done === undefined) this.track(new Promise<void>((resolve) => (order.done = resolve)));
  }

  private skipGap(order: Order): void {
    if (order.held.size === 0) return;
    order.next = Math.min(...order.held.keys());
    this.drain(order);
  }

  private apply(write: ClientStorageWrite): void {
    const applied = this.entries.apply(write);
    this.supersede(write);
    if (isEmptyWrite(applied)) return;
    this.digest = undefined;
    this.changeCount += 1;
    this.changed();
    const chars = writeChars(applied);
    for (const [client, reservation] of this.reserved) {
      if (client === write.client) continue;
      reservation.writes.push(applied);
      reservation.chars += chars;
      if (reservation.writes.length > RESERVATION_WRITES || reservation.chars > RESERVATION_CHARS) this.unreserve(client);
    }
    for (const [client, listeners] of this.listeners) if (client !== write.client) for (const listener of listeners) listener({ kind: "write", write: applied });
  }

  private supersede(write: ClientStorageWrite): void {
    const reservation = this.reserved.get(write.client);
    if (reservation === undefined) return;
    const own = new Set([...write.set.map(([key]) => key), ...write.remove]);
    const kept = reservation.writes.map((each) => ({ set: each.set.filter(([key]) => !own.has(key)), remove: each.remove.filter((key) => !own.has(key)) })).filter((each) => !isEmptyWrite(each));
    reservation.writes.splice(0, reservation.writes.length, ...kept);
    reservation.chars = kept.reduce((sum, each) => sum + writeChars(each), 0);
  }

  private unreserve(client: string): Reservation | undefined {
    const reservation = this.reserved.get(client);
    if (reservation === undefined) return undefined;
    clearTimeout(reservation.timer);
    this.reserved.delete(client);
    return reservation;
  }

  reserve(): string {
    for (const oldest of this.reserved.keys()) {
      if (this.reserved.size < RESERVATIONS) break;
      this.unreserve(oldest);
    }
    const client = randomUUID();
    const timer = setTimeout(() => this.unreserve(client), RESERVATION_MS).unref();
    this.reserved.set(client, { writes: [], chars: 0, timer });
    return client;
  }

  subscribe(client: string, listener: (event: SharedStorageEvent) => void): Promise<() => void> {
    const reservation = this.unreserve(client);
    if (reservation !== undefined) {
      for (const write of reservation.writes) listener({ kind: "write", write });
      return Promise.resolve(this.listen(client, listener));
    }
    return this.settled().then(() => {
      listener({ kind: "reset", entries: this.snapshot() });
      return this.listen(client, listener);
    });
  }

  private listen(client: string, listener: (event: SharedStorageEvent) => void): () => void {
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
    this.digest = undefined;
    this.changeCount += 1;
    for (const client of [...this.reserved.keys()]) this.unreserve(client);
    for (const order of this.orders.values()) {
      clearTimeout(order.timer);
      for (const held of order.held.values()) held.answer();
      order.done?.();
    }
    this.orders.clear();
    this.heldWrites = 0;
    this.heldChars = 0;
  }
}
