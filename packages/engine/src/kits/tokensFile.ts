import { randomUUID } from "node:crypto";
import { readFile, rename, rm, stat, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { documentKits, projectTokensScript, shapeKitOf, tokensScript, type Kit } from "@unframed/domain";

export const TOKENS_FILE = "unframed-tokens.js";

export const kitOf = (records: ReadonlyArray<{ readonly typeName?: string; readonly meta?: unknown }>): Kit | null => {
  const document = records.find((record) => record.typeName === "document");
  const kit = (document?.meta as { unframed?: { kit?: unknown } } | undefined)?.unframed?.kit;
  return kit === undefined || kit === null ? null : (kit as Kit);
};

let kitsV2 = false;

export const useKitsV2 = (on: boolean): void => {
  kitsV2 = on;
};

export const kitsV2On = (): boolean => kitsV2;

type RecordLike = { readonly typeName?: string; readonly type?: string; readonly id?: unknown; readonly meta?: unknown };

export type KitSource = Kit | null | ((shape: RecordLike) => Kit | null);

export const kitSourceOf = (records: ReadonlyArray<RecordLike>): KitSource => {
  const kits = kitsV2 ? documentKits(records) : null;
  return kits === null ? kitOf(records) : (shape) => shapeKitOf(kits, shape);
};

export const kitFor = (source: KitSource, shape: RecordLike): Kit | null => (typeof source === "function" ? source(shape) : source);

export const shapeKitIn = (records: ReadonlyArray<RecordLike>, shape: RecordLike | undefined): Kit | null => {
  const kits = kitsV2 ? documentKits(records) : null;
  return kits === null ? kitOf(records) : shapeKitOf(kits, shape);
};

const scriptOf = (records: ReadonlyArray<RecordLike> | Kit | null): string => {
  if (records === null || !Array.isArray(records)) return tokensScript(records as Kit | null);
  const kits = kitsV2 ? documentKits(records) : null;
  return kits === null || Object.keys(kits.kits).length === 0 ? tokensScript(kitOf(records)) : projectTokensScript(kits);
};

let queue: Promise<void> = Promise.resolve();

const writeOne = async (folder: string, source: ReadonlyArray<RecordLike> | Kit | null): Promise<void> => {
  const text = scriptOf(source);
  const path = join(folder, TOKENS_FILE);
  const current = await readFile(path, "utf8").catch(() => undefined);
  if (current === text) return;
  if (!(await stat(folder).then((info) => info.isDirectory(), () => false))) return;
  const temp = join(dirname(folder), `.${TOKENS_FILE}.${randomUUID()}.tmp`);
  try {
    await writeFile(temp, text, "utf8");
    await rename(temp, path);
  } catch (error) {
    await rm(temp, { force: true }).catch(() => {});
    throw error;
  }
};

export const ensureTokens = (folder: string, kit: ReadonlyArray<RecordLike> | Kit | null): Promise<void> => {
  const run = queue.then(() => writeOne(folder, kit));
  queue = run.catch(() => undefined);
  return run;
};

const inflight = new Set<Promise<unknown>>();

export const ensureTokensFor = (folder: () => Promise<string | undefined>, kit: ReadonlyArray<RecordLike> | Kit | null, onError: (error: unknown) => void): void => {
  const write = queue.then(async () => {
    const path = await folder();
    if (path !== undefined) await writeOne(path, kit);
  });
  queue = write.catch(() => undefined);
  const run = write.catch(onError);
  inflight.add(run);
  void run.finally(() => inflight.delete(run));
};

export const settleTokens = async (): Promise<void> => {
  while (inflight.size > 0) await Promise.all([...inflight]);
};
