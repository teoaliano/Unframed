import { appendFile, mkdir, rename, stat } from "node:fs/promises";
import { join } from "node:path";
import { ACTIVITY_FILE, ACTIVITY_ROTATED_FILE, redactActivity } from "@unframed/domain";

export type ActivitySource = "engine" | "web";

interface Target {
  readonly file: string;
  readonly rotated: string;
  readonly maxBytes: number;
  readonly ready: Promise<void>;
}

let target: Target | undefined;
let size = 0;
let pending: string[] = [];
let draining: Promise<void> | undefined;

export const startActivity = (options: { readonly dir: string; readonly maxBytes: number } | undefined): void => {
  target = undefined;
  pending = [];
  size = 0;
  if (options === undefined) return;
  const file = join(options.dir, ACTIVITY_FILE);
  const ready = mkdir(options.dir, { recursive: true })
    .then(() => stat(file))
    .then(
      (info) => {
        size = info.size;
      },
      () => {
        size = 0;
      },
    );
  target = { file, rotated: join(options.dir, ACTIVITY_ROTATED_FILE), maxBytes: options.maxBytes, ready };
};

export const activityOn = (): boolean => target !== undefined;

const lineOf = (source: ActivitySource, kind: string, fields: Record<string, unknown>, at: string): string | undefined => {
  try {
    const { project, at: _at, source: _source, kind: _kind, ...rest } = redactActivity(fields);
    return `${JSON.stringify({ at, source, kind, ...(typeof project === "string" ? { project } : {}), ...rest })}\n`;
  } catch {
    return undefined;
  }
};

const write = async (into: Target): Promise<void> => {
  await into.ready;
  while (pending.length > 0 && target === into) {
    const lines = pending;
    pending = [];
    for (const line of lines) {
      const bytes = Buffer.byteLength(line);
      if (size > 0 && size + bytes > into.maxBytes) {
        await rename(into.file, into.rotated).catch(() => undefined);
        size = 0;
      }
      try {
        await appendFile(into.file, line);
        size += bytes;
      } catch {}
    }
  }
};

const drain = (): void => {
  const into = target;
  if (into === undefined || draining !== undefined) return;
  draining = write(into).finally(() => {
    draining = undefined;
    if (pending.length > 0) drain();
  });
};

export const recordActivity = (source: ActivitySource, kind: string, fields: Record<string, unknown> = {}, at: string = new Date().toISOString()): void => {
  if (target === undefined) return;
  const line = lineOf(source, kind, fields, at);
  if (line === undefined) return;
  pending.push(line);
  drain();
};

export const activity = (kind: string, fields: Record<string, unknown> = {}): void => recordActivity("engine", kind, fields);

export const settleActivity = async (): Promise<void> => {
  while (draining !== undefined) await draining;
};
