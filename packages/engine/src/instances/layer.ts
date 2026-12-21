import { createHash, randomBytes } from "node:crypto";
import { existsSync, watch, type FSWatcher } from "node:fs";
import { copyFile, mkdir, readFile, readdir, rm, stat, writeFile } from "node:fs/promises";
import { totalmem } from "node:os";
import type { DatabaseSync } from "node:sqlite";
import { dirname, join } from "node:path";
import { UnframedError, unframedError, type Instance, type InstanceRecording, type InstanceState, type KeptIn, type MockRecordResult, type RepositorySetup } from "@unframed/contracts";
import { MOCKS_FOLDER, otherOriginsListed, recordedMockFile, type MockLogEntry, type RecordSettings } from "@unframed/domain";
import type { TLRecord } from "@tldraw/tlschema";
import {
  INSTANCE_IDLE_MS,
  lastLines,
  INSTANCE_NOT_FOUND,
  INSTANCE_NOT_LIVE,
  INSTANCE_REMOVED,
  NOT_RECORDING,
  NO_PRESTART,
  NO_RUN_COMMAND,
  NOT_A_REPOSITORY_PROJECT,
  REPOSITORY_NOT_FOUND,
  appendLogTail,
  badBranchName,
  branchTaken,
  copiedEnvFiles,
  countsAsChange,
  defaultInstanceBranch,
  instanceMemoryBudget,
  mayPrestart,
  exitedBeforeListening,
  inferredSetup,
  listenedPorts,
  mentionsTakenPort,
  movedPort,
  neverListened,
  portHeldBy,
  proxyFailed,
  leftRunning,
  strayStopped,
  restartedAfterStop,
  packageScripts,
  prestartFinished,
  prestartWanted,
  portInUse,
  portTakenRetry,
  projectSlug,
  serverExited,
  setupFailed,
  changedFields,
  setupFileMissing,
  setupFileOutside,
  setupFilePath,
  setupFileTracked,
  setupRunRefused,
  shapeRunCommand,
  singlePortMoved,
  uncommittedWork,
  unknownBase,
  unsavedWork,
  worktreePath,
  checkpointStorePath,
  type PrestartQueue,
} from "@unframed/domain";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as PubSub from "effect/PubSub";
import * as Stream from "effect/Stream";
import { errorText } from "../log.ts";
import { activity } from "../activity.ts";
import { LoginShell } from "../loginShell.ts";
import { ProjectDatabase } from "../projectDatabase.ts";
import { Projects } from "../projects.ts";
import { excludeFromGit, makeGit, gitOutput, gitStdout } from "../repositories/git.ts";
import { readRepository, readRepositoryProject, writeRepository, type StoredRepository } from "../repositories/tables.ts";
import { Config } from "../services.ts";
import { Shutdown } from "../shutdown.ts";
import { answers, freePort, heldByOther, spawnTracked, stopStrays, stopTracked, sweepLeftovers, type StoppedRun, type Tracked } from "./processes.ts";
import { StateTokens, type ScreenStatePayload } from "./stateTokens.ts";
import { SharedStorage } from "./sharedStorage.ts";
import { MAX_MOCK_BYTES, mockFilesOf, type MockFiles, type Recording } from "./mockFiles.ts";
import { readFrozen } from "../screens/frozenStates.ts";
import { isScreenShape } from "../screens/firstScreen.ts";
import { savedCrossSite, startInstanceProxy, type InstanceProxy } from "./proxy.ts";
import { forgetCopies, insertInstance, lastUsedInstance, markInstalled, markRemoved, markUsed, readCopied, readInstances, writeCopied, type StoredInstance } from "./tables.ts";
import { sweepStaleIndexes } from "./instancePatch.ts";
import { dropLegacyCheckpoints, removeCheckpointStore } from "./checkpoints.ts";
import { instanceScheduler } from "./scheduler.ts";

const LOG_TAIL_CHARS = 16_000;
const LOG_PUBLISH_MS = 500;
const TOUCH_DEBOUNCE_MS = 300;
const STORAGE_QUIET_MS = 5_000;
const START_TIMEOUT_MS = 120_000;
const PROBE_EVERY_MS = 150;
const PORT_RELEASE_MS = 3_000;
const MOVED_SETTLE_MS = 15_000;
const PORT_RETRIES = 1;
const STOP_GRACE_MS = 3_000;
const SHUTDOWN_GRACE_MS = 1_500;
const SETUP_FILES_FOLDER = "setup-files";
const SAMPLE_EVERY_MS = 15_000;

const sha256Hex = (bytes: string | Uint8Array): string => createHash("sha256").update(bytes).digest("hex");
const sha256Of = (path: string): Promise<string | undefined> => readFile(path).then(sha256Hex, () => undefined);

export interface SharedFiles {
  readonly copiedInto: ReadonlyArray<string>;
  readonly keptIn: ReadonlyArray<KeptIn>;
}

export interface CreateOptions {
  readonly base?: string;
  readonly branch?: string;
}

export interface RemoveOptions {
  readonly force?: boolean;
  readonly deleteBranch?: boolean;
}

export class Instances extends Context.Service<
  Instances,
  {
    readonly create: (project: string, options: CreateOptions) => Effect.Effect<Instance, UnframedError>;
    readonly remove: (project: string, id: string, options: RemoveOptions) => Effect.Effect<Instance, UnframedError>;
    readonly list: (project: string) => Effect.Effect<ReadonlyArray<Instance>, UnframedError>;
    readonly status: (project: string, id: string) => Effect.Effect<Instance, UnframedError>;
    readonly start: (project: string, id: string) => Effect.Effect<Instance, UnframedError>;
    readonly stop: (project: string, id: string) => Effect.Effect<Instance, UnframedError>;
    readonly demand: (project: string, client: string, ids: ReadonlyArray<string>, connection?: string) => Effect.Effect<ReadonlyArray<Instance>, UnframedError>;
    readonly release: (connection: string) => Effect.Effect<void>;
    readonly prestart: (project: string, id?: string) => Effect.Effect<{ readonly instance: string | null }, UnframedError>;
    readonly branches: (project: string) => Effect.Effect<{ readonly branches: ReadonlyArray<string>; readonly current: string }, UnframedError>;
    readonly saveSetup: (project: string, setup: RepositorySetup, from: string) => Effect.Effect<SharedFiles, UnframedError>;
    readonly everyChange: Stream.Stream<Instance>;
    readonly changes: (project: string) => Stream.Stream<Instance, UnframedError>;
    readonly touched: Stream.Stream<{ readonly project: string; readonly id: string }>;
    readonly storageSettled: Stream.Stream<{ readonly project: string; readonly id: string }>;
    readonly screenParked: Stream.Stream<{ readonly project: string; readonly id: string; readonly shape: string }>;
    readonly shownScreens: (project: string, id: string) => ReadonlySet<string>;
    readonly storageVersion: (project: string, id: string) => string | undefined;
    readonly storageChanges: (project: string, id: string) => number | undefined;
    readonly stateToken: (project: string, id: string, payload: ScreenStatePayload) => Effect.Effect<string, UnframedError>;
    readonly screenPort: (project: string, id: string, shape: string, holdsState: boolean) => Effect.Effect<number, UnframedError>;
    readonly releaseScreen: (project: string, id: string, shape: string) => Effect.Effect<void>;
    readonly picturePort: (project: string, id: string) => Effect.Effect<number | undefined>;
    readonly screensChanged: (project: string, removed: ReadonlyArray<string>, records: ReadonlyMap<string, TLRecord>) => void;
    readonly noteChanges: (project: string, id: string, count: number) => void;
    readonly mockLog: (project: string, id: string) => Effect.Effect<ReadonlyArray<MockLogEntry>, UnframedError>;
    readonly recordStart: (project: string, id: string, settings: RecordSettings) => Effect.Effect<Instance, UnframedError>;
    readonly recordStop: (project: string, id: string, save: boolean) => Effect.Effect<MockRecordResult, UnframedError>;
    readonly shareSetupFiles: (project: string, from: string, files: ReadonlyArray<string>) => Effect.Effect<SharedFiles, UnframedError>;
  }
>()("unframed/engine/Instances") {}

interface Live {
  readonly project: string;
  stored: StoredInstance;
  state: InstanceState;
  upstreamPort: number | null;
  reservedPort: number | null;
  error: string | null;
  log: string;
  process: Tracked | undefined;
  proxy: InstanceProxy | undefined;
  lastProxyPort: number | null;
  readonly screenPorts: Map<string, number>;
  watcher: FSWatcher | undefined;
  touchTimer: NodeJS.Timeout | undefined;
  storageTimer: NodeJS.Timeout | undefined;
  changes: number;
  readonly tokens: StateTokens;
  readonly storage: SharedStorage;
  readonly mocks: MockFiles;
  demandOrder: number;
  lastDemandedAt: number;
  lastChangeAt: number;
  rss: number;
  suppressed: boolean;
  retry: boolean;
  stopping: boolean;
  queue: Promise<unknown>;
  logTimer: NodeJS.Timeout | undefined;
  running: RepositorySetup | undefined;
  leftBehind: string | undefined;
  stoppedRuns: ReadonlyArray<StoppedRun>;
}

interface RepositoryContext {
  readonly slug: string;
  readonly repository: StoredRepository;
  readonly db: DatabaseSync;
}

const isRemoved = (live: Live): boolean => live.state === "removed";

const recordingView = (recording: Recording | undefined): InstanceRecording | null =>
  recording === undefined ? null : { responses: recording.exchanges.length, origins: recording.settings.origins, ...otherOriginsListed(recording.otherOrigins), file: recording.settings.file, full: recording.full };

const fileExists = (path: string): Promise<boolean> => stat(path).then((info) => info.isFile(), () => false);

export const instancesLayer = Layer.effect(
  Instances,
  Effect.gen(function* () {
    const config = yield* Config;
    const database = yield* ProjectDatabase;
    const projects = yield* Projects;
    const loginShell = yield* LoginShell;
    const shutdown = yield* Shutdown;
    const git = makeGit(loginShell);
    const events = yield* PubSub.unbounded<Instance>();
    const touches = yield* PubSub.unbounded<{ readonly project: string; readonly id: string }>();
    const settles = yield* PubSub.unbounded<{ readonly project: string; readonly id: string }>();
    const parks = yield* PubSub.unbounded<{ readonly project: string; readonly id: string; readonly shape: string }>();
    const pidDir = join(config.dataDir, "instance-pids");
    yield* Effect.promise(() => sweepLeftovers(pidDir));

    const lives = new Map<string, Live>();
    const loaded = new Set<string>();
    const keyOf = (project: string, id: string) => `${project}/${id}`;

    const view = (live: Live): Instance => ({
      id: live.stored.id,
      repository: live.project,
      branch: live.stored.branch,
      baseRef: live.stored.baseRef,
      worktree: live.stored.worktree,
      state: live.state,
      proxyPort: live.proxy?.port ?? null,
      upstreamPort: live.upstreamPort,
      error: live.error,
      log: live.log,
      changes: live.changes,
      recording: recordingView(live.mocks.recording()),
    });

    const publish = (live: Live) => {
      Effect.runSync(PubSub.publish(events, view(live)));
    };

    const setState = (live: Live, state: InstanceState, patch: Partial<Pick<Live, "upstreamPort" | "error">> = {}) => {
      const from = live.state;
      const failedAgain = state === "failed" && patch.error !== undefined && patch.error !== live.error;
      if (from !== state || failedAgain) {
        activity("instance.state", {
          project: live.project,
          instance: live.stored.id,
          from,
          to: state,
          ...(patch.upstreamPort === undefined || patch.upstreamPort === null ? {} : { port: patch.upstreamPort }),
          ...(state === "failed" ? { error: patch.error ?? live.error, lastLines: lastLines(live.log, 12) } : {}),
        });
      }
      live.state = state;
      if (patch.upstreamPort !== undefined) live.upstreamPort = patch.upstreamPort;
      if (patch.error !== undefined) live.error = patch.error;
      publish(live);
    };

    const appendLog = (live: Live, chunk: string) => {
      live.log = appendLogTail(live.log, chunk, LOG_TAIL_CHARS);
      if (live.logTimer !== undefined) return;
      live.logTimer = setTimeout(() => {
        live.logTimer = undefined;
        publish(live);
      }, LOG_PUBLISH_MS);
      live.logTimer.unref();
    };

    const enqueue = <A>(live: Live, run: Effect.Effect<A>): Promise<A> => {
      const next = live.queue.then(() => Effect.runPromise(run));
      live.queue = next.catch(() => undefined);
      return next;
    };

    const fresh = (project: string, stored: StoredInstance, state: InstanceState): Live => {
      const live: Live = {
      project,
      stored,
      state,
      upstreamPort: null,
      reservedPort: null,
      error: null,
      log: "",
      process: undefined,
      proxy: undefined,
      lastProxyPort: null,
      screenPorts: new Map(),
      watcher: undefined,
      touchTimer: undefined,
      storageTimer: undefined,
      changes: 0,
      tokens: new StateTokens(),
      storage: new SharedStorage(() => storageChanged(live)),
      mocks: mockFilesOf(stored.worktree, () => publish(live)),
      demandOrder: 0,
      lastDemandedAt: 0,
      lastChangeAt: 0,
      rss: 0,
      suppressed: false,
      retry: false,
      stopping: false,
      queue: Promise.resolve(),
      logTimer: undefined,
      running: undefined,
      leftBehind: undefined,
      stoppedRuns: [],
      };
      return live;
    };

    const repositoryOf = (project: string) =>
      Effect.gen(function* () {
        const slug = projectSlug(project);
        const repository = slug === "" ? undefined : yield* database.peek(slug, readRepositoryProject);
        if (repository === undefined) return yield* unframedError("bad_request", NOT_A_REPOSITORY_PROJECT);
        const { db } = yield* database.open(slug);
        if (!loaded.has(slug)) {
          for (const stored of readInstances(db)) {
            const key = keyOf(slug, stored.id);
            if (!lives.has(key)) lives.set(key, fresh(slug, stored, stored.removedAt === null ? "stopped" : "removed"));
          }
          loaded.add(slug);
        }
        return { slug, repository, db } satisfies RepositoryContext;
      });

    const find = (project: string, id: string) =>
      Effect.gen(function* () {
        const context = yield* repositoryOf(project);
        const live = lives.get(keyOf(context.slug, id));
        if (live === undefined) return yield* unframedError("not_found", INSTANCE_NOT_FOUND);
        return { context, live };
      });

    const writeDb = (slug: string, write: (db: DatabaseSync) => void) =>
      Effect.flatMap(database.open(slug), ({ db }) =>
        Effect.try({ try: () => write(db), catch: (error) => unframedError("internal", `Could not save the Instance: ${errorText(error)}`) }),
      );

    const setupOf = (repository: StoredRepository, worktree: string) =>
      Effect.promise(async (): Promise<RepositorySetup | null> => {
        if (repository.setup !== null) return repository.setup;
        const packageJson = await readFile(join(worktree, "package.json"), "utf8").catch(() => undefined);
        const files = await readdir(worktree).catch(() => []);
        return inferredSetup({ packageJson, files });
      });

    const spawnFor = (live: Live, role: "setup" | "run", command: string, extraEnv: Record<string, string>, onOutput?: (chunk: string) => void) =>
      Effect.map(loginShell.setup, ({ env }) => {
        const tracked = spawnTracked({
          command,
          cwd: live.stored.worktree,
          env: { ...env, ...extraEnv },
          ports: extraEnv.PORT === undefined ? [] : [Number(extraEnv.PORT)],
          pidFile: join(pidDir, `${live.project}--${live.stored.id}.json`),
          onOutput: (chunk) => {
            appendLog(live, chunk);
            onOutput?.(chunk);
          },
        });
        live.process = tracked;
        const startedAt = Date.now();
        void tracked.exited.then(() => {
          if (tracked.ports.size > 0) live.stoppedRuns = [...live.stoppedRuns, { mark: tracked.mark, ports: [...tracked.ports] }];
        });
        void tracked.exited.then((code) =>
          activity("instance.exit", {
            project: live.project,
            instance: live.stored.id,
            role,
            code,
            ms: Date.now() - startedAt,
            expected: live.stopping || live.state === "removed",
            lastLines: lastLines(live.log, 12),
          }),
        );
        return tracked;
      });

    const runSetup = (live: Live, command: string) =>
      Effect.gen(function* () {
        setState(live, "installing", { error: null });
        appendLog(live, `$ ${command}\n`);
        activity("instance.setup", { project: live.project, instance: live.stored.id, command });
        const tracked = yield* spawnFor(live, "setup", command, {});
        const code = yield* Effect.promise(() => tracked.exited);
        if (live.process === tracked) live.process = undefined;
        if (live.state === "removed") return false;
        if (live.stopping) {
          setState(live, "stopped");
          return false;
        }
        if (code !== 0) {
          setState(live, "failed", { error: setupFailed(code) });
          return false;
        }
        yield* Effect.ignore(writeDb(live.project, (db) => markInstalled(db, live.stored.id)));
        live.stored = { ...live.stored, installed: true };
        setState(live, "stopped");
        return true;
      });

    const reservedPorts = () => new Set([...lives.values()].flatMap((live) => (live.reservedPort === null ? [] : [live.reservedPort])));

    type Verdict =
      | { readonly kind: "live"; readonly port: number }
      | { readonly kind: "failed"; readonly error: string; readonly portTaken: boolean }
      | { readonly kind: "stopped" };

    const movedSettleMs = config.testInstanceMovedSettleMs ?? MOVED_SETTLE_MS;
    const startTimeoutMs = config.testInstanceStartTimeoutMs ?? START_TIMEOUT_MS;

    const answeringElsewhere = async (port: number, output: string): Promise<number | undefined> => {
      for (const candidate of listenedPorts(output)) if (candidate !== port && (await answers(candidate))) return candidate;
      return undefined;
    };

    const rootsOfOthers = (live: Live): number[] => [...lives.values()].flatMap((other) => (other === live ? [] : (other.process?.child.pid ?? [])));

    const stopStraysOf = async (live: Live, single: boolean) => {
      const owners = [...lives.values()].filter((other) => other.project === live.project && (single || other === live || isRemoved(other)));
      const runs = owners.flatMap((owner) => owner.stoppedRuns);
      const strays = await stopStrays(pidDir, runs, STOP_GRACE_MS, rootsOfOthers(live));
      for (const owner of owners) owner.stoppedRuns = owner.stoppedRuns.filter((run) => !runs.includes(run) || strays.remembered.includes(run));
      for (const { app, port } of strays.stopped) {
        activity("instance.strayStopped", { project: live.project, instance: live.stored.id, app, port });
        appendLog(live, `${strayStopped(app, port)}\n`);
      }
    };

    const stopRun = async (live: Live, tracked: Tracked, graceMs: number) => {
      live.leftBehind = undefined;
      const after = await stopTracked(tracked, graceMs, rootsOfOthers(live));
      if (after === undefined) return;
      if (after.kind === "restarted") {
        live.leftBehind = restartedAfterStop(after.supervisor, after.app);
        activity("instance.restarted", { project: live.project, instance: live.stored.id, supervisor: after.supervisor, app: after.app });
      } else {
        live.leftBehind = leftRunning(after.app, after.port);
        activity("instance.leftRunning", { project: live.project, instance: live.stored.id, app: after.app, port: after.port });
      }
      appendLog(live, `${live.leftBehind}\n`);
    };

    const awaitListening = async (live: Live, tracked: Tracked, port: number, output: () => string, keepMoved: boolean): Promise<Verdict> => {
      const deadline = Date.now() + startTimeoutMs;
      let elsewhereSince: number | undefined;
      for (;;) {
        if (live.stopping || live.state === "removed") return { kind: "stopped" };
        if (tracked.hasExited()) return { kind: "failed", error: exitedBeforeListening(await tracked.exited, port), portTaken: mentionsTakenPort(output()) };
        const holder = (await answers(port)) ? await heldByOther(port, tracked, rootsOfOthers(live)) : null;
        if (holder === undefined) return { kind: "live", port };
        const other = await answeringElsewhere(port, output());
        if (other === undefined) elsewhereSince = undefined;
        else if (Date.now() - (elsewhereSince ??= Date.now()) >= movedSettleMs) {
          return keepMoved ? { kind: "live", port: other } : { kind: "failed", error: movedPort(port, other), portTaken: false };
        }
        if (Date.now() > deadline) return { kind: "failed", error: holder === null ? neverListened(port, startTimeoutMs / 1000) : portHeldBy(port, holder, startTimeoutMs / 1000), portTaken: false };
        await new Promise((resolve) => setTimeout(resolve, PROBE_EVERY_MS));
      }
    };

    const heldAfterRelease = async (port: number): Promise<boolean> => {
      const deadline = Date.now() + PORT_RELEASE_MS;
      while (await answers(port)) {
        if (Date.now() > deadline) return true;
        await new Promise((resolve) => setTimeout(resolve, PROBE_EVERY_MS));
      }
      return false;
    };

    const storageChanged = (live: Live) => {
      clearTimeout(live.storageTimer);
      live.storageTimer = setTimeout(() => {
        live.storageTimer = undefined;
        Effect.runSync(PubSub.publish(settles, { project: live.project, id: live.stored.id }));
      }, STORAGE_QUIET_MS);
      live.storageTimer.unref();
    };

    const touch = (live: Live) => {
      clearTimeout(live.touchTimer);
      live.touchTimer = setTimeout(() => {
        live.touchTimer = undefined;
        Effect.runSync(PubSub.publish(touches, { project: live.project, id: live.stored.id }));
      }, TOUCH_DEBOUNCE_MS);
      live.touchTimer.unref();
    };

    const noteChanges = (project: string, id: string, count: number) => {
      const live = lives.get(keyOf(project, id));
      if (live === undefined || isRemoved(live) || live.changes === count) return;
      live.changes = count;
      publish(live);
    };

    const watchWorktree = (live: Live): FSWatcher | undefined => {
      touch(live);
      try {
        const watcher = watch(live.stored.worktree, { recursive: true }, (_event, file) => {
          if (file !== null) live.mocks.touched(String(file));
          if (file === null || countsAsChange(String(file))) {
            live.lastChangeAt = Date.now();
            touch(live);
          }
        });
        watcher.on("error", () => watcher.close());
        watcher.unref();
        return watcher;
      } catch {
        return undefined;
      }
    };

    const recordSinglePort = (slug: string, port: number) =>
      Effect.ignore(
        writeDb(slug, (db) => {
          const repository = readRepository(db);
          if (repository?.setup?.portMode.mode !== "single") return;
          writeRepository(db, { ...repository, setup: { ...repository.setup, portMode: { mode: "single", port } } });
        }),
      );

    const startNow = (context: RepositoryContext, live: Live) =>
      Effect.gen(function* () {
        if (live.state === "live" || live.state === "removed") return undefined;
        yield* Effect.promise(() => sweepStaleIndexes(live.stored.worktree).catch(() => undefined));
        const setup = yield* setupOf(context.repository, live.stored.worktree);
        if (setup === null || setup.runCommand.trim() === "") return unframedError("bad_request", NO_RUN_COMMAND);
        if (!live.stored.installed && setup.setupCommand.trim() !== "") {
          if (!(yield* runSetup(live, setup.setupCommand))) return undefined;
        }
        const single = setup.portMode.mode === "single";
        yield* Effect.promise(() => stopStraysOf(live, single));
        let port = setup.portMode.mode === "single" ? setup.portMode.port : yield* Effect.promise(() => freePort(reservedPorts()));
        if (single && (yield* Effect.promise(() => heldAfterRelease(port)))) {
          setState(live, "failed", { upstreamPort: null, error: live.leftBehind ?? portInUse(port) });
          return undefined;
        }
        const packageJson = yield* Effect.promise(() => readFile(join(live.stored.worktree, "package.json"), "utf8").catch(() => undefined));
        for (let attempt = 0; ; attempt++) {
          const shaped = shapeRunCommand({ command: setup.runCommand, port, scripts: packageScripts(packageJson) });
          live.reservedPort = port;
          setState(live, "starting", { upstreamPort: null, error: null });
          appendLog(live, `$ ${shaped.command}\n`);
          activity("instance.start", { project: live.project, instance: live.stored.id, command: shaped.command, port, portMode: setup.portMode.mode, env: shaped.env });
          let output = "";
          const tracked = yield* spawnFor(live, "run", shaped.command, shaped.env, (chunk) => (output = appendLogTail(output, chunk, LOG_TAIL_CHARS)));
          const verdict = yield* Effect.promise(() => awaitListening(live, tracked, port, () => output, single));
          if (verdict.kind === "live") {
            const upstream = verdict.port;
            if (upstream !== port) {
              activity("instance.movedPort", { project: live.project, instance: live.stored.id, from: port, to: upstream });
              appendLog(live, `${singlePortMoved(port, upstream)}\n`);
              live.reservedPort = upstream;
              tracked.holdsPort(upstream);
              yield* recordSinglePort(context.slug, upstream);
            }
            const proxied = yield* Effect.result(
              Effect.tryPromise({
                try: async () =>
                  startInstanceProxy({
                    upstreamPort: upstream,
                    preferredPort: live.lastProxyPort,
                    states: live.tokens,
                    storage: live.storage,
                    parked: (shape) => Effect.runSync(PubSub.publish(parks, { project: live.project, id: live.stored.id, shape })),
                    mocks: live.mocks,
                    frozen: async (id) => readFrozen(await Effect.runPromise(projects.folder(context.slug)).catch(() => undefined), id),
                    crossSite: await savedCrossSite(live.stored.worktree),
                  }),
                catch: (error) => proxyFailed(errorText(error)),
              }),
            );
            if (proxied._tag === "Success") {
              live.proxy = proxied.success;
              live.lastProxyPort = proxied.success.port;
              live.lastChangeAt = Date.now();
              live.watcher = watchWorktree(live);
              live.running = setup;
              live.leftBehind = undefined;
              activity("instance.listening", { project: live.project, instance: live.stored.id, port: upstream, proxyPort: proxied.success.port });
              setState(live, "live", { upstreamPort: upstream });
              void tracked.exited.then(async (code) => {
                if (live.process !== tracked) return;
                live.process = undefined;
                live.reservedPort = null;
                const expected = live.stopping || live.state === "removed";
                await closeProxy(live);
                if (expected) return;
                setState(live, "failed", { upstreamPort: null, error: serverExited(code) });
              });
              return undefined;
            }
            yield* Effect.promise(() => stopRun(live, tracked, STOP_GRACE_MS));
            if (live.process === tracked) live.process = undefined;
            live.reservedPort = null;
            if (!isRemoved(live)) setState(live, "failed", { upstreamPort: null, error: proxied.failure });
            return undefined;
          }
          yield* Effect.promise(() => stopRun(live, tracked, STOP_GRACE_MS));
          if (live.process === tracked) live.process = undefined;
          live.reservedPort = null;
          if (verdict.kind === "failed" && verdict.portTaken && !single && attempt < PORT_RETRIES && !live.stopping && !isRemoved(live)) {
            const tried = port;
            port = yield* Effect.promise(() => freePort(new Set([...reservedPorts(), tried])));
            appendLog(live, `${portTakenRetry(port)}\n`);
            continue;
          }
          if (verdict.kind === "failed" && !isRemoved(live)) setState(live, "failed", { upstreamPort: null, error: verdict.error });
          return undefined;
        }
      });

    const closeProxy = async (live: Live) => {
      const proxy = live.proxy;
      live.proxy = undefined;
      live.watcher?.close();
      live.watcher = undefined;
      live.rss = 0;
      await proxy?.close();
    };

    const halt = (live: Live) =>
      Effect.promise(async () => {
        live.stopping = true;
        try {
          if (live.process !== undefined) await stopRun(live, live.process, STOP_GRACE_MS);
          await live.queue;
          await closeProxy(live);
        } finally {
          live.stopping = false;
          live.process = undefined;
          live.reservedPort = null;
        }
      });

    const copyInto = async (from: string, to: string, files: ReadonlyArray<string>) => {
      for (const file of files) {
        const source = join(from, file);
        const target = join(to, file);
        if (!(await fileExists(source)) || existsSync(target)) continue;
        await mkdir(dirname(target), { recursive: true });
        await copyFile(source, target);
      }
    };

    const placeSetupFile = async (db: DatabaseSync, stored: string, instance: { readonly id: string; readonly worktree: string }, file: string, keeps: (current: string | undefined, sha256: string) => boolean): Promise<"copied" | "kept" | "absent"> => {
      const sha256 = await sha256Of(join(stored, file));
      if (sha256 === undefined) return "absent";
      const target = join(instance.worktree, file);
      if (existsSync(target) && keeps(await sha256Of(target), sha256)) return "kept";
      await mkdir(dirname(target), { recursive: true });
      await copyFile(join(stored, file), target);
      writeCopied(db, instance.id, file, sha256);
      return "copied";
    };

    const prepareWorktree = (context: RepositoryContext, live: Live) =>
      Effect.gen(function* () {
        const { root, gitCommonDir } = context.repository;
        const ignored = gitOutput(yield* git(root, ["ls-files", "-z", "--others", "--ignored", "--exclude-standard", "--", ":(glob)**/.env*"])) ?? "";
        const envFiles = copiedEnvFiles(ignored.split("\0").filter((path) => path !== ""));
        const setupFiles = context.repository.setup?.files ?? [];
        const folder = yield* projects.folder(context.slug);
        const { db } = yield* database.open(context.slug);
        yield* Effect.tryPromise({
          try: async () => {
            await copyInto(root, live.stored.worktree, envFiles);
            if (folder !== undefined) for (const file of setupFiles) await placeSetupFile(db, join(folder, SETUP_FILES_FOLDER), live.stored, file, () => true);
            await excludeFromGit(gitCommonDir, [...envFiles, ...setupFiles]);
          },
          catch: (error) => unframedError("internal", `Could not prepare the worktree: ${errorText(error)}`),
        });
      });

    const copyOver = async (from: string, to: string, files: ReadonlyArray<string>) => {
      for (const file of files) {
        await mkdir(dirname(join(to, file)), { recursive: true });
        await copyFile(join(from, file), join(to, file));
      }
    };

    const checkFiles = (live: Live, asked: ReadonlyArray<string>) =>
      Effect.gen(function* () {
        const files: string[] = [];
        for (const file of asked) {
          const path = setupFilePath(file);
          if (path === undefined) return yield* unframedError("bad_request", setupFileOutside(file));
          if (gitOutput(yield* git(live.stored.worktree, ["ls-files", "--error-unmatch", "--", path])) !== undefined) return yield* unframedError("bad_request", setupFileTracked(path));
          if (!(yield* Effect.promise(() => fileExists(join(live.stored.worktree, path))))) return yield* unframedError("bad_request", setupFileMissing(path));
          if (!files.includes(path)) files.push(path);
        }
        return files;
      });

    const copySetupFiles = (context: RepositoryContext, live: Live, files: ReadonlyArray<string>) =>
      Effect.gen(function* () {
        const folder = yield* projects.folder(context.slug);
        if (folder === undefined) return yield* unframedError("not_found", REPOSITORY_NOT_FOUND);
        const { db } = yield* database.open(context.slug);
        const others: Array<{ readonly id: string; readonly branch: string; readonly worktree: string; readonly tracked: ReadonlyArray<string> }> = [];
        for (const other of lives.values()) {
          if (other.project !== context.slug || other === live || isRemoved(other)) continue;
          const listed = gitStdout(yield* git(other.stored.worktree, ["ls-files", "-z", "--", ...files]));
          if (listed !== undefined) others.push({ id: other.stored.id, branch: other.stored.branch, worktree: other.stored.worktree, tracked: listed.split("\0").filter((file) => files.includes(file)) });
        }
        return yield* Effect.tryPromise({
          try: async (): Promise<SharedFiles> => {
            const stored = join(folder, SETUP_FILES_FOLDER);
            const before = new Map<string, string | undefined>();
            for (const file of files) before.set(file, await sha256Of(join(stored, file)));
            await copyOver(live.stored.worktree, stored, files);
            const copiedInto: string[] = [];
            const keptIn: KeptIn[] = [];
            for (const other of others) {
              const kept = [...other.tracked];
              let copied = false;
              for (const file of files) {
                if (other.tracked.includes(file)) continue;
                const last = readCopied(db, other.id, file) ?? before.get(file);
                const placed = await placeSetupFile(db, stored, other, file, (current, sha256) => current === undefined || (current !== sha256 && current !== last));
                if (placed === "kept") kept.push(file);
                if (placed === "copied") copied = true;
              }
              if (copied) copiedInto.push(other.id);
              if (kept.length > 0) keptIn.push({ instance: other.id, branch: other.branch, files: kept });
            }
            await excludeFromGit(context.repository.gitCommonDir, files);
            return { copiedInto, keptIn };
          },
          catch: (error) => unframedError("internal", `Could not copy Setup's files: ${errorText(error)}`),
        });
      });

    const shareFiles = (project: string, from: string, asked: ReadonlyArray<string>) =>
      Effect.gen(function* () {
        const { context, live } = yield* find(project, from);
        if (isRemoved(live)) return yield* unframedError("bad_request", INSTANCE_REMOVED);
        const files = yield* checkFiles(live, asked);
        const shared = yield* copySetupFiles(context, live, files);
        return { context, files, shared };
      });

    const runsAs = (setup: RepositorySetup | null | undefined, candidate: RepositorySetup) =>
      setup !== null && setup !== undefined && setup.runCommand === candidate.runCommand && JSON.stringify(setup.portMode) === JSON.stringify(candidate.portMode);

    const prove = (context: RepositoryContext, live: Live, setup: RepositorySetup) =>
      Effect.promise(async (): Promise<string | undefined> => {
        if (runsAs(context.repository.setup, setup) || (live.state === "live" && runsAs(live.running, setup))) return undefined;
        const wasLive = live.state === "live";
        const othersRunning = [...lives.values()].filter((other) => other !== live && other.project === context.slug && (other.state === "live" || other.state === "starting"));
        await stopNow(live, "setup check");
        const refused = await startInstance({ ...context, repository: { ...context.repository, setup } }, live);
        if (live.state === "live") return undefined;
        const reason = refused?.message ?? live.error ?? serverExited(null);
        if (!isRemoved(live)) {
          if (wasLive && context.repository.setup !== null) void startInstance(context, live);
          else await stopNow(live, "setup check");
        }
        for (const other of othersRunning) if (other.state === "stopped") void startInstance(context, other);
        return reason;
      });

    const saveSetup = (project: string, setup: RepositorySetup, from: string) =>
      Effect.gen(function* () {
        const { context, live } = yield* find(project, from);
        if (isRemoved(live)) return yield* unframedError("bad_request", INSTANCE_REMOVED);
        const files = yield* checkFiles(live, setup.files);
        const refused = yield* prove(context, live, { ...setup, files });
        if (refused !== undefined) return yield* unframedError("bad_request", setupRunRefused(refused));
        const { copiedInto, keptIn } = yield* copySetupFiles(context, live, files);
        let previous: RepositorySetup | null = null;
        yield* writeDb(context.slug, (db) => {
          const current = readRepository(db) ?? context.repository;
          previous = current.setup;
          writeRepository(db, { ...current, setup: { ...setup, files } });
        });
        activity("setup.save", { project: context.slug, instance: from, changed: changedFields(previous, { ...setup, files }), copiedInto, kept: keptIn.length, runCommand: setup.runCommand, portMode: setup.portMode, warnings: setup.warnings.length, mocks: setup.mocks.length, files });
        return { copiedInto, keptIn };
      });

    const shareSetupFiles = (project: string, from: string, asked: ReadonlyArray<string>) =>
      Effect.gen(function* () {
        const { context, files, shared } = yield* shareFiles(project, from, asked);
        yield* writeDb(context.slug, (db) => {
          const current = readRepository(db) ?? context.repository;
          if (current.setup === null) return;
          writeRepository(db, { ...current, setup: { ...current.setup, files: [...new Set([...current.setup.files, ...files])] } });
        });
        return shared;
      });

    const mockLog = (project: string, id: string) => Effect.map(find(project, id), ({ live }) => live.mocks.log());

    const recordStart = (project: string, id: string, settings: RecordSettings) =>
      Effect.gen(function* () {
        const { context, live } = yield* find(project, id);
        if (isRemoved(live)) return yield* unframedError("bad_request", INSTANCE_REMOVED);
        live.mocks.startRecording(settings);
        activity("mocks.record.start", { project: context.slug, instance: id, origins: settings.origins.length, file: settings.file });
        return view(live);
      });

    const recordStop = (project: string, id: string, save: boolean) =>
      Effect.gen(function* () {
        const { context, live } = yield* find(project, id);
        const recording = live.mocks.recording();
        if (recording === undefined) return yield* unframedError("bad_request", NOT_RECORDING);
        const origins = otherOriginsListed(recording.otherOrigins);
        const built = save && !isRemoved(live) && recording.exchanges.length > 0 ? recordedMockFile(recording.exchanges, { maxBytes: MAX_MOCK_BYTES }) : undefined;
        if (built === undefined || built.handlers.length === 0) {
          live.mocks.stopRecording();
          activity("mocks.record.stop", { project: context.slug, instance: id, saved: false, responses: recording.exchanges.length, left: built?.left.length ?? 0 });
          return { ...origins, file: null, responses: recording.exchanges.length, handlers: [], collections: [], left: [...(built?.left ?? [])], copiedInto: [], keptIn: [] } satisfies MockRecordResult;
        }
        const path = `${MOCKS_FOLDER}/${recording.settings.file}`;
        if (gitOutput(yield* git(live.stored.worktree, ["ls-files", "--error-unmatch", "--", path])) !== undefined) return yield* unframedError("bad_request", setupFileTracked(path));
        yield* Effect.tryPromise({
          try: async () => {
            await mkdir(join(live.stored.worktree, MOCKS_FOLDER), { recursive: true });
            await writeFile(join(live.stored.worktree, path), built.source);
          },
          catch: (error) => unframedError("internal", `Could not write the recorded mock file: ${errorText(error)}`),
        });
        yield* writeDb(context.slug, (db) => writeCopied(db, live.stored.id, path, sha256Hex(built.source)));
        live.mocks.stopRecording({ quiet: true });
        live.mocks.touched(path);
        const { copiedInto, keptIn } = yield* shareSetupFiles(project, id, [path]);
        activity("mocks.record.stop", { project: context.slug, instance: id, saved: true, responses: built.responses, handlers: built.handlers.length, collections: built.collections.length, left: built.left.length, copiedInto: copiedInto.length, kept: keptIn.length });
        return {
          ...origins,
          file: path,
          responses: built.responses,
          handlers: [...built.handlers],
          collections: [...built.collections],
          left: [...built.left],
          copiedInto: [...copiedInto],
          keptIn,
        } satisfies MockRecordResult;
      });

    const create = (project: string, options: CreateOptions) =>
      Effect.gen(function* () {
        const context = yield* repositoryOf(project);
        const { root, baseBranch } = context.repository;
        if (!existsSync(root)) return yield* unframedError("not_found", REPOSITORY_NOT_FOUND);
        const id = randomBytes(4).toString("hex");
        const branch = options.branch?.trim() || defaultInstanceBranch(id);
        if (gitOutput(yield* git(root, ["check-ref-format", "--branch", branch])) === undefined) return yield* unframedError("bad_request", badBranchName(branch));
        if (gitOutput(yield* git(root, ["rev-parse", "--verify", "--quiet", `refs/heads/${branch}`])) !== undefined) {
          return yield* unframedError("conflict", branchTaken(branch));
        }
        const baseRef = options.base?.trim() || baseBranch;
        const baseCommit = gitOutput(yield* git(root, ["rev-parse", "--verify", "--quiet", `${baseRef}^{commit}`]))?.trim();
        if (!baseCommit) return yield* unframedError("bad_request", unknownBase(baseRef));
        const worktree = worktreePath(config.dataDir, context.slug, branch, id);
        yield* Effect.promise(() => mkdir(dirname(worktree), { recursive: true }));
        const added = yield* git(root, ["worktree", "add", "--quiet", "--no-track", "-b", branch, worktree, baseRef]);
        if (gitOutput(added) === undefined) {
          return yield* unframedError("internal", `Could not create the worktree: ${added.kind === "exited" ? added.output.trim() : added.kind}`);
        }
        const stored: StoredInstance = { id, branch, baseRef, baseCommit, worktree, installed: false, createdAt: new Date().toISOString(), removedAt: null };
        activity("instance.create", { project: context.slug, instance: id, branch, base: baseRef });
        yield* writeDb(context.slug, (db) => insertInstance(db, stored));
        const live = fresh(context.slug, stored, "creating");
        lives.set(keyOf(context.slug, id), live);
        publish(live);
        const prepared = yield* Effect.result(prepareWorktree(context, live));
        if (prepared._tag === "Failure") {
          setState(live, "failed", { error: prepared.failure.message });
          return view(live);
        }
        const setup = yield* setupOf(context.repository, worktree);
        if (setup === null || setup.setupCommand.trim() === "") {
          yield* writeDb(context.slug, (db) => markInstalled(db, id));
          live.stored = { ...live.stored, installed: true };
          setState(live, "stopped");
          return view(live);
        }
        setState(live, "installing");
        void enqueue(live, runSetup(live, setup.setupCommand)).then(() => scheduler.kick());
        return view(live);
      });

    const remove = (project: string, id: string, options: RemoveOptions) =>
      Effect.gen(function* () {
        const { context, live } = yield* find(project, id);
        if (live.state === "removed") return view(live);
        const root = context.repository.root;
        const { branch, worktree, baseRef, baseCommit } = live.stored;
        const branchExists = gitOutput(yield* git(root, ["rev-parse", "--verify", "--quiet", `refs/heads/${branch}`])) !== undefined;
        if (options.force !== true) {
          if (existsSync(worktree)) {
            const status = gitOutput(yield* git(worktree, ["status", "--porcelain"]));
            if (status === undefined || status.trim() !== "") return yield* unframedError("conflict", uncommittedWork(branch));
          }
          if (branchExists) {
            const upstream = gitOutput(yield* git(root, ["rev-parse", "--abbrev-ref", "--symbolic-full-name", `refs/heads/${branch}@{upstream}`]))?.trim();
            const baseResolves = gitOutput(yield* git(root, ["rev-parse", "--verify", "--quiet", `${baseRef}^{commit}`])) !== undefined;
            const not = [baseCommit, ...(baseResolves ? [baseRef] : []), ...(upstream ? [upstream] : [])];
            const ahead = gitStdout(yield* git(root, ["rev-list", "--count", `refs/heads/${branch}`, "--not", ...not]))?.trim();
            if (ahead !== "0") return yield* unframedError("conflict", unsavedWork(branch));
          }
        }
        activity("instance.stop", { project: context.slug, instance: id, reason: "removed", from: live.state });
        yield* halt(live);
        yield* Effect.promise(() => stopStraysOf(live, false));
        yield* removeCheckpointStore(checkpointStorePath(config.dataDir, context.slug, id));
        yield* dropLegacyCheckpoints(git, root, id);
        yield* git(root, ["worktree", "remove", "--force", "--force", worktree]);
        yield* Effect.promise(() => rm(worktree, { recursive: true, force: true }));
        yield* git(root, ["worktree", "prune"]);
        if (options.deleteBranch === true && branchExists) yield* git(root, ["branch", "-D", branch]);
        const removedAt = new Date().toISOString();
        yield* writeDb(context.slug, (db) => {
          markRemoved(db, id, removedAt);
          forgetCopies(db, id);
        });
        live.stored = { ...live.stored, removedAt };
        live.storage.clear();
        live.screenPorts.clear();
        setState(live, "removed", { upstreamPort: null });
        return view(live);
      });

    const list = (project: string) =>
      Effect.map(repositoryOf(project), ({ slug }) => [...lives.values()].filter((live) => live.project === slug).map(view));

    const status = (project: string, id: string) => Effect.map(find(project, id), ({ live }) => view(live));

    const stopNow = async (live: Live, reason: "requested" | "single port" | "budget" | "idle" | "setup check", note?: string) => {
      if (live.state === "removed") return;
      activity("instance.stop", { project: live.project, instance: live.stored.id, reason, from: live.state, ...(reason === "budget" ? { rssBytes: live.rss, budgetBytes: budget } : {}) });
      await Effect.runPromise(halt(live));
      if (note !== undefined) appendLog(live, `${note}\n`);
      if (!isRemoved(live)) setState(live, "stopped", { upstreamPort: null, error: live.leftBehind ?? live.error });
    };

    const repositoryLocks = new Map<string, Promise<unknown>>();

    const singlePort = (context: RepositoryContext) => context.repository.setup?.portMode.mode === "single";

    const holdingRepository = <A>(slug: string, work: () => Promise<A>): Promise<A> => {
      const run = (repositoryLocks.get(slug) ?? Promise.resolve()).then(work);
      repositoryLocks.set(
        slug,
        run.catch(() => undefined),
      );
      return run;
    };

    const startInstance = (context: RepositoryContext, live: Live): Promise<UnframedError | undefined> => {
      if (!singlePort(context)) return enqueue(live, startNow(context, live));
      yieldPrestart(context.slug, live);
      return holdingRepository(context.slug, async () => {
        for (const other of lives.values()) {
          if (other !== live && other.project === context.slug && (other.state === "live" || other.state === "starting")) await stopNow(other, "single port");
        }
        return enqueue(live, startNow(context, live));
      });
    };

    const start = (project: string, id: string) =>
      Effect.gen(function* () {
        const { context, live } = yield* find(project, id);
        if (live.state === "removed") return yield* unframedError("conflict", INSTANCE_REMOVED);
        const refused = yield* Effect.promise(() => startInstance(context, live));
        if (refused !== undefined) return yield* refused;
        return view(live);
      });

    const stop = (project: string, id: string) =>
      Effect.gen(function* () {
        const { live } = yield* find(project, id);
        yield* Effect.promise(() => stopNow(live, "requested"));
        return view(live);
      });

    const budget = config.testInstanceBudgetBytes ?? instanceMemoryBudget(totalmem());

    const recordUse = (slug: string, ids: ReadonlyArray<string>, at: number) => {
      if (ids.length === 0) return;
      const stamp = new Date(at).toISOString();
      void Effect.runPromise(Effect.ignore(writeDb(slug, (db) => ids.forEach((id) => markUsed(db, id, stamp)))));
    };

    const scheduler = instanceScheduler<Live, RepositoryContext>({
      lives,
      keyOf,
      contextOf: (slug) => Effect.runPromise(Effect.result(repositoryOf(slug))).then((found) => (found._tag === "Failure" ? undefined : found.success)),
      singlePort,
      start: startInstance,
      fail: (live, error) => setState(live, "failed", { error }),
      stop: (live, reason, note) => stopNow(live, reason, note),
      recordUse,
      idleMs: config.testInstanceIdleMs ?? INSTANCE_IDLE_MS,
      sampleMs: config.testInstanceSampleMs ?? SAMPLE_EVERY_MS,
      budget,
    });
    const { isDemanded, running } = scheduler;

    const demand = (project: string, client: string, ids: ReadonlyArray<string>, connection?: string) =>
      Effect.map(repositoryOf(project), ({ slug }) => [...scheduler.demand(slug, client, ids, connection)].map((id) => view(lives.get(keyOf(slug, id))!)));

    const release = (connection: string) => Effect.sync(() => scheduler.release(connection));

    let prestarts: PrestartQueue = NO_PRESTART;

    const prestartContext = async (live: Live): Promise<RepositoryContext | undefined> => {
      const found = await Effect.runPromise(Effect.result(repositoryOf(live.project)));
      if (found._tag === "Failure" || !existsSync(found.success.repository.root)) return undefined;
      const setup = found.success.repository.setup;
      const others = [...lives.values()].filter((other) => other !== live && other.project === live.project);
      const allowed = mayPrestart({
        state: live.state,
        demanded: isDemanded(live),
        suppressed: live.suppressed,
        installed: live.stored.installed,
        setup: setup === null ? null : { runCommand: setup.runCommand, setupCommand: setup.setupCommand, single: setup.portMode.mode === "single" },
        othersBusy: others.some((other) => other.state === "live" || other.state === "starting" || isDemanded(other)),
        runningRss: running().map((instance) => instance.rss),
        budget,
      });
      return allowed ? found.success : undefined;
    };

    const startPrestart = async (live: Live): Promise<void> => {
      const found = await prestartContext(live);
      if (found === undefined) return;
      const begin = async () => {
        const context = await prestartContext(live);
        if (context === undefined) return;
        live.demandOrder = 0;
        await enqueue(live, startNow(context, live));
      };
      return singlePort(found) ? holdingRepository(found.slug, begin) : begin();
    };

    const runPrestarts = (key: string | undefined): void => {
      if (key === undefined) return;
      const live = lives.get(key);
      void (live === undefined ? Promise.resolve() : startPrestart(live).catch(() => undefined)).then(() => {
        const next = prestartFinished(prestarts);
        prestarts = next.queue;
        runPrestarts(next.start);
      });
    };

    const yieldPrestart = (slug: string, live: Live) => {
      const key = prestarts.running;
      const current = key === undefined ? undefined : lives.get(key);
      if (current === undefined || current === live || current.project !== slug || isDemanded(current)) return;
      void stopNow(current, "single port");
    };

    const prestart = (project: string, id?: string) =>
      Effect.gen(function* () {
        const context = yield* repositoryOf(project);
        const target = id ?? lastUsedInstance(context.db);
        const live = target === undefined ? undefined : lives.get(keyOf(context.slug, target));
        if (live === undefined || (yield* Effect.promise(() => prestartContext(live))) === undefined) return { instance: null };
        const wanted = prestartWanted(prestarts, keyOf(context.slug, live.stored.id));
        prestarts = wanted.queue;
        runPrestarts(wanted.start);
        return { instance: live.stored.id };
      });

    const changes = (project: string) =>
      Stream.unwrap(
        Effect.gen(function* () {
          const subscription = yield* PubSub.subscribe(events);
          const current = yield* list(project);
          const slug = projectSlug(project);
          return Stream.concat(
            Stream.fromIterable(current),
            Stream.fromSubscription(subscription).pipe(Stream.filter((instance) => instance.repository === slug)),
          );
        }),
      );

    yield* shutdown.register(
      "dev servers",
      Effect.promise(() => {
        scheduler.close();
        return Promise.all(
          [...lives.values()].map(async (live) => {
            live.stopping = true;
            if (live.process !== undefined) await stopTracked(live.process, SHUTDOWN_GRACE_MS);
            await closeProxy(live);
          }),
        );
      }),
    );

    const branches = (project: string) =>
      Effect.gen(function* () {
        const { repository } = yield* repositoryOf(project);
        if (!existsSync(repository.root)) return yield* unframedError("not_found", REPOSITORY_NOT_FOUND);
        const listed = gitOutput(yield* git(repository.root, ["for-each-ref", "--sort=-committerdate", "--format=%(refname:short)", "refs/heads"])) ?? "";
        const current = gitOutput(yield* git(repository.root, ["symbolic-ref", "--quiet", "--short", "HEAD"]))?.trim() || repository.baseBranch;
        return { branches: listed.split("\n").map((line) => line.trim()).filter((line) => line !== ""), current };
      });

    const everyChange = Stream.unwrap(Effect.map(PubSub.subscribe(events), (subscription) => Stream.fromSubscription(subscription)));

    const touched = Stream.unwrap(Effect.map(PubSub.subscribe(touches), (subscription) => Stream.fromSubscription(subscription)));

    const storageSettled = Stream.unwrap(Effect.map(PubSub.subscribe(settles), (subscription) => Stream.fromSubscription(subscription)));

    const screenParked = Stream.unwrap(Effect.map(PubSub.subscribe(parks), (subscription) => Stream.fromSubscription(subscription)));

    const shownScreens = (project: string, id: string): ReadonlySet<string> => lives.get(keyOf(projectSlug(project), id))?.proxy?.shown() ?? new Set();

    const storageVersion = (project: string, id: string) => lives.get(keyOf(projectSlug(project), id))?.storage.version();

    const storageChanges = (project: string, id: string) => lives.get(keyOf(projectSlug(project), id))?.storage.changes();

    const stateToken = (project: string, id: string, payload: ScreenStatePayload) => Effect.map(find(project, id), ({ live }) => live.tokens.issue(payload));

    const screenPort = (project: string, id: string, shape: string, holdsState: boolean) =>
      Effect.gen(function* () {
        const { live } = yield* find(project, id);
        const proxy = live.proxy;
        if (live.state !== "live" || proxy === undefined) return yield* unframedError("conflict", INSTANCE_NOT_LIVE);
        const port = yield* Effect.tryPromise({ try: () => proxy.screenPort(shape, live.screenPorts.get(shape), holdsState), catch: (error) => unframedError("internal", proxyFailed(errorText(error))) });
        live.screenPorts.set(shape, port);
        return port;
      });

    const releaseScreen = (project: string, id: string, shape: string) =>
      Effect.flatMap(Effect.orElseSucceed(Effect.map(find(project, id), ({ live }) => live), () => undefined), (live) => {
        if (live === undefined) return Effect.void;
        live.screenPorts.delete(shape);
        const proxy = live.proxy;
        return proxy === undefined ? Effect.void : Effect.promise(() => proxy.releaseScreen(shape));
      });

    const picturePort = (project: string, id: string) =>
      Effect.flatMap(Effect.orElseSucceed(Effect.map(find(project, id), ({ live }) => live), () => undefined), (live) => {
        const proxy = live?.state === "live" ? live.proxy : undefined;
        return proxy === undefined ? Effect.succeed(undefined) : Effect.promise(() => proxy.picturePort().catch(() => undefined));
      });

    const screensChanged = (project: string, removed: ReadonlyArray<string>, records: ReadonlyMap<string, TLRecord>) => {
      const slug = projectSlug(project);
      const changed = [...records.values()].filter((record) => record.typeName === "shape");
      for (const live of lives.values()) {
        if (live.project !== slug) continue;
        const left = [...removed, ...changed.filter((record) => !(isScreenShape(record) && record.props.instance === live.stored.id)).map((record) => record.id)];
        for (const shape of left) {
          live.screenPorts.delete(shape);
          void live.proxy?.releaseScreen(shape);
        }
      }
    };

    return Instances.of({ create, remove, list, status, start, stop, demand, release, prestart, branches, saveSetup, everyChange, changes, touched, storageSettled, screenParked, shownScreens, storageVersion, storageChanges, noteChanges, stateToken, screenPort, releaseScreen, picturePort, screensChanged, mockLog, recordStart, recordStop, shareSetupFiles });
  }),
);
