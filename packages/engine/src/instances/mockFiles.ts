import { readdir, readFile, stat } from "node:fs/promises";
import { join, relative, sep } from "node:path";
import {
  isMockFileName,
  MOCK_MODULES_FOLDER,
  mockFilesSource,
  mockLogKept,
  mockModulePaths,
  MOCKS_FOLDER,
  mockRuntimeSource,
  recordingKept,
  recordPrefix,
  type MockLogEntry,
  type MockSourceFile,
  type RecordedBatch,
  type RecordedExchange,
  type RecordSettings,
} from "@unframed/domain";

const CHANGE_DEBOUNCE_MS = 120;
const RECHECK_MS = 1000;
export const MAX_MOCK_BYTES = 512_000;

export interface MockFiles {
  readonly files: () => Promise<ReadonlyArray<MockSourceFile>>;
  readonly runtime: () => Promise<string>;
  readonly source: () => Promise<string>;
  readonly module: (pathname: string) => Promise<string | undefined>;
  readonly touched: (path: string) => void;
  readonly subscribe: (listener: () => void) => () => void;
  readonly note: (entries: ReadonlyArray<MockLogEntry>) => void;
  readonly log: () => ReadonlyArray<MockLogEntry>;
  readonly recording: () => Recording | undefined;
  readonly startRecording: (settings: RecordSettings) => void;
  readonly recorded: (batch: RecordedBatch) => void;
  readonly stopRecording: (options?: { readonly quiet?: boolean }) => Recording | undefined;
}

export interface Recording {
  readonly settings: RecordSettings;
  readonly exchanges: ReadonlyArray<RecordedExchange>;
  readonly otherOrigins: ReadonlyArray<string>;
  readonly full: boolean;
}

const isUnder = (path: string, folder: string): boolean => {
  const normal = path.split(sep).join("/");
  return normal === folder || normal.startsWith(`${folder}/`);
};

export const listFiles = async (root: string, folder: string): Promise<string[]> => {
  const entries = await readdir(folder, { withFileTypes: true }).catch(() => []);
  const found: string[] = [];
  for (const entry of entries) {
    const path = join(folder, entry.name);
    if (entry.isDirectory()) found.push(...(await listFiles(root, path)));
    else if (entry.isFile()) found.push(relative(root, path).split(sep).join("/"));
  }
  return found;
};

type ListedMockFile =
  | (MockSourceFile & { readonly loaded: true })
  | { readonly name: string; readonly loaded: false; readonly reason: "size"; readonly bytes: number }
  | { readonly name: string; readonly loaded: false; readonly reason: "unreadable"; readonly error: unknown };

export const listMockFiles = async (worktree: string): Promise<ReadonlyArray<ListedMockFile>> => {
  const folder = join(worktree, MOCKS_FOLDER);
  const names = (await readdir(folder).catch(() => [] as string[])).filter(isMockFileName).sort();
  const listed: ListedMockFile[] = [];
  for (const name of names) {
    const path = join(folder, name);
    const info = await stat(path).catch(() => undefined);
    if (info === undefined || !info.isFile()) continue;
    if (info.size > MAX_MOCK_BYTES) listed.push({ name, loaded: false, reason: "size", bytes: info.size });
    else
      listed.push(
        await readFile(path, "utf8").then(
          (source): ListedMockFile => ({ name, loaded: true, source }),
          (error: unknown): ListedMockFile => ({ name, loaded: false, reason: "unreadable", error }),
        ),
      );
  }
  return listed;
};

export const mockFilesOf = (worktree: string, onRecording: () => void = () => undefined): MockFiles => {
  const folder = join(worktree, MOCKS_FOLDER);
  const modulesFolder = join(worktree, MOCK_MODULES_FOLDER);
  const listeners = new Set<() => void>();
  let timer: NodeJS.Timeout | undefined;
  let modules: Promise<ReadonlySet<string>> | undefined;
  let entries: ReadonlyArray<MockLogEntry> = [];
  let signature: string | undefined;
  let recheck: NodeJS.Timeout | undefined;
  let recording: Recording | undefined;

  const signatureOf = async (): Promise<string> => {
    const found = (await listFiles(folder, folder)).sort();
    const parts: string[] = [];
    for (const path of found) {
      const info = await stat(join(folder, path)).catch(() => undefined);
      if (info !== undefined) parts.push(`${path}:${info.size}:${info.mtimeMs}`);
    }
    return parts.join("\n");
  };

  const announce = () => {
    modules = undefined;
    for (const listener of listeners) listener();
  };

  let checking: Promise<void> = Promise.resolve();
  const check = (): Promise<void> =>
    (checking = checking.then(async () => {
      const now = await signatureOf();
      const before = signature;
      signature = now;
      if (before !== undefined && now !== before && listeners.size > 0) announce();
    }));

  const files = async (): Promise<ReadonlyArray<MockSourceFile>> =>
    (await listMockFiles(worktree)).flatMap((file) => {
      if (file.loaded) return [{ name: file.name, source: file.source }];
      if (file.reason === "unreadable") throw file.error;
      return [];
    });

  const listModules = (): Promise<ReadonlySet<string>> => {
    modules ??= listFiles(modulesFolder, modulesFolder).then((found) => new Set(found));
    return modules;
  };

  return {
    files,
    runtime: async () => {
      const settings = recording?.settings;
      return `${settings === undefined ? "" : recordPrefix(settings)}${mockRuntimeSource(await files())}`;
    },
    source: async () => mockFilesSource(await files()),
    module: async (pathname) => {
      const known = await listModules();
      if (known.size === 0) return undefined;
      const hit = mockModulePaths(pathname).find((path) => known.has(path));
      return hit === undefined ? undefined : readFile(join(modulesFolder, hit), "utf8").catch(() => undefined);
    },
    touched: (path) => {
      if (!isUnder(path, MOCKS_FOLDER)) return;
      if (isUnder(path, MOCK_MODULES_FOLDER)) modules = undefined;
      clearTimeout(timer);
      timer = setTimeout(() => {
        timer = undefined;
        void check();
      }, CHANGE_DEBOUNCE_MS);
      timer.unref();
    },
    subscribe: (listener) => {
      listeners.add(listener);
      if (recheck === undefined) {
        checking = checking.then(() => {
          signature = undefined;
        });
        void check();
        recheck = setInterval(() => void check(), RECHECK_MS);
        recheck.unref();
      }
      return () => {
        listeners.delete(listener);
        if (listeners.size > 0 || recheck === undefined) return;
        clearInterval(recheck);
        recheck = undefined;
      };
    },
    note: (added) => {
      entries = mockLogKept(entries, added);
    },
    log: () => entries,
    recording: () => recording,
    startRecording: (settings) => {
      recording = { settings, exchanges: [], otherOrigins: [], full: false };
      onRecording();
      announce();
    },
    recorded: (batch) => {
      if (recording === undefined || (batch.kept.length === 0 && batch.otherOrigins.every((origin) => recording!.otherOrigins.includes(origin)))) return;
      const kept = recordingKept(recording.exchanges, batch.kept);
      recording = { ...recording, exchanges: kept.exchanges, otherOrigins: [...new Set([...recording.otherOrigins, ...batch.otherOrigins])], full: recording.full || kept.full };
      onRecording();
    },
    stopRecording: (options) => {
      const stopped = recording;
      recording = undefined;
      if (stopped !== undefined) {
        onRecording();
        if (options?.quiet !== true) announce();
      }
      return stopped;
    },
  };
};
