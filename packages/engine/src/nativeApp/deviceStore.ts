import { createHash, createHmac, randomBytes, randomInt, randomUUID, timingSafeEqual } from "node:crypto";
import { readFileSync } from "node:fs";
import type { NativeDevice, NativeDeviceKind } from "@unframed/contracts";
import { NATIVE_KEY_PATTERN, nativeDeviceName, nativePairingMessage, pairingAttempt, startPairingCode, type PendingCode } from "@unframed/domain";
import { writeFileAtomic } from "../atomicFile.ts";
import { errorText, logError } from "../log.ts";

const LAST_SEEN_WRITE_MS = 60_000;

interface StoredDevice {
  readonly id: string;
  readonly name: string;
  readonly kind: NativeDeviceKind;
  readonly keySha256: string;
  readonly pairedAt: string;
  lastSeenAt: string | null;
}

export const keyFingerprint = (key: string): string => createHash("sha256").update(key).digest("hex");

const readStore = (path: string): { devices: StoredDevice[]; refusing: boolean } => {
  let text: string;
  try {
    text = readFileSync(path, "utf8");
  } catch (error) {
    return { devices: [], refusing: (error as NodeJS.ErrnoException).code !== "ENOENT" };
  }
  try {
    const list = (JSON.parse(text) as { devices?: unknown } | null)?.devices;
    return Array.isArray(list) ? { devices: list as StoredDevice[], refusing: false } : { devices: [], refusing: true };
  } catch {
    return { devices: [], refusing: true };
  }
};

export type PairOutcome = { ok: true; key: string; device: NativeDevice } | { ok: false; message: string };

export class NativeDeviceStore {
  private readonly path: string;
  private devices: StoredDevice[];
  private refusing: boolean;
  private pending: PendingCode | undefined;
  private writes: Promise<void> = Promise.resolve();

  constructor(path: string) {
    this.path = path;
    const loaded = readStore(path);
    this.devices = loaded.devices;
    this.refusing = loaded.refusing;
    if (this.refusing) logError("native: could not read native-devices.json, so every paired device is refused until one pairs again.");
  }

  startPairing(now: Date = new Date()): { code: string; expiresAt: string } {
    const code = String(randomInt(0, 1_000_000)).padStart(6, "0");
    this.pending = startPairingCode(code, now.getTime());
    return { code, expiresAt: new Date(this.pending.expiresAt).toISOString() };
  }

  async pair(input: { code: string; name: string; kind: NativeDeviceKind }, machine: string, now: Date = new Date()): Promise<PairOutcome> {
    const attempt = pairingAttempt(this.pending, input.code, now.getTime());
    this.pending = attempt.state;
    if (!attempt.outcome.ok) return { ok: false, message: nativePairingMessage(attempt.outcome.reason, machine) };
    const key = randomBytes(32).toString("hex");
    const stored: StoredDevice = {
      id: randomUUID(),
      name: nativeDeviceName(input.name, input.kind),
      kind: input.kind,
      keySha256: keyFingerprint(key),
      pairedAt: now.toISOString(),
      lastSeenAt: null,
    };
    const before = this.devices;
    this.devices = this.refusing ? [stored] : [...before, stored];
    try {
      await this.persist();
    } catch (error) {
      this.devices = before;
      throw new Error(`Could not save the paired device: ${errorText(error)}`);
    }
    this.refusing = false;
    return { ok: true, key, device: view(stored) };
  }

  resolve(key: string): { id: string } | undefined {
    if (this.refusing || !NATIVE_KEY_PATTERN.test(key)) return undefined;
    const digest = Buffer.from(keyFingerprint(key));
    for (const device of this.devices) {
      const known = Buffer.from(device.keySha256);
      if (known.length === digest.length && timingSafeEqual(known, digest)) return { id: device.id };
    }
    return undefined;
  }

  signPath(deviceId: string, path: string, ttlMs: number, now: number = Date.now()): string | undefined {
    const device = this.devices.find((candidate) => candidate.id === deviceId);
    if (device === undefined) return undefined;
    const expires = now + ttlMs;
    return `${device.id}.${expires}.${signature(device.keySha256, path, expires)}`;
  }

  verifyPath(path: string, token: string, now: number = Date.now()): { id: string } | undefined {
    if (this.refusing) return undefined;
    const [id, expiresText, given] = token.split(".");
    if (id === undefined || expiresText === undefined || given === undefined || !/^\d+$/.test(expiresText)) return undefined;
    const expires = Number(expiresText);
    if (expires <= now) return undefined;
    const device = this.devices.find((candidate) => candidate.id === id);
    if (device === undefined) return undefined;
    const expected = Buffer.from(signature(device.keySha256, path, expires));
    const actual = Buffer.from(given);
    return expected.length === actual.length && timingSafeEqual(expected, actual) ? { id } : undefined;
  }

  list(): NativeDevice[] {
    return [...this.devices].sort((a, b) => (a.pairedAt < b.pairedAt ? 1 : a.pairedAt > b.pairedAt ? -1 : 0)).map(view);
  }

  touch(id: string, now: Date = new Date()): void {
    const device = this.devices.find((candidate) => candidate.id === id);
    if (!device) return;
    const last = device.lastSeenAt === null ? undefined : Date.parse(device.lastSeenAt);
    if (last !== undefined && now.getTime() - last < LAST_SEEN_WRITE_MS) return;
    device.lastSeenAt = now.toISOString();
    void this.persist().catch((error: unknown) => logError(`could not record a call from device ${id}: ${errorText(error)}`));
  }

  async revoke(id: string): Promise<boolean> {
    const before = this.devices;
    if (!before.some((device) => device.id === id)) return false;
    this.devices = before.filter((device) => device.id !== id);
    try {
      await this.persist();
    } catch (error) {
      this.devices = before;
      throw new Error(`Could not remove the device: ${errorText(error)}`);
    }
    return true;
  }

  private persist(): Promise<void> {
    const text = `${JSON.stringify({ devices: this.devices }, null, 2)}\n`;
    const next = this.writes.then(() => writeFileAtomic(this.path, text));
    this.writes = next.catch(() => {});
    return next;
  }
}

const signature = (secret: string, path: string, expires: number): string =>
  createHmac("sha256", secret).update(`${path}\n${expires}`).digest("base64url");

const view = (device: StoredDevice): NativeDevice => ({
  id: device.id,
  name: device.name,
  kind: device.kind,
  pairedAt: device.pairedAt,
  lastSeenAt: device.lastSeenAt,
});
