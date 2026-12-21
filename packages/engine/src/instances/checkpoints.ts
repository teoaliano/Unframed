import { randomBytes } from "node:crypto";
import { existsSync } from "node:fs";
import { copyFile, lstat, mkdir, readdir, rename, rm, rmdir } from "node:fs/promises";
import { dirname, join, relative, resolve, sep } from "node:path";
import { unframedError, type CodeChange } from "@unframed/contracts";
import {
  CHECKPOINT_FILE_LIMIT,
  CHECKPOINT_GONE,
  CHECKPOINT_REFS,
  checkpointMessage,
  checkpointStorePath,
  emptyFoldersOf,
  excludedPathspecs,
  instanceCheckpointRefs,
  parseRawDiff,
  rollableFiles,
  skippedOf,
  takeHomePathspecs,
} from "@unframed/domain";
import * as Effect from "effect/Effect";
import { gitFailure, gitOutput, gitStdout, nulList, type Git } from "../repositories/git.ts";
import { sweepTemporaryIndexes, temporaryIndexIn } from "./instancePatch.ts";

export interface CheckpointPlace {
  readonly worktree: string;
  readonly pathspec: ReadonlyArray<string>;
  readonly store: string;
}

export const checkpointPlace = (dataDir: string, id: string, at: { readonly slug: string; readonly worktree: string; readonly pathspec: ReadonlyArray<string> }): CheckpointPlace => ({
  worktree: at.worktree,
  pathspec: at.pathspec,
  store: checkpointStorePath(dataDir, at.slug, id),
});

const IDENTITY = { GIT_AUTHOR_NAME: "Unframed", GIT_AUTHOR_EMAIL: "unframed@localhost", GIT_COMMITTER_NAME: "Unframed", GIT_COMMITTER_EMAIL: "unframed@localhost" };

const STALE_OBJECTS = "1.hour.ago";

const scope = (at: CheckpointPlace, skipped: ReadonlyArray<string>) => [...at.pathspec, ...takeHomePathspecs, ...excludedPathspecs(skipped)];

const objects = (store: string) => ({ GIT_OBJECT_DIRECTORY: join(store, "objects") });

const inStore = (git: Git, store: string, args: ReadonlyArray<string>) => git(dirname(store), ["--git-dir", store, ...args]);

const BATCH = 100;

const batches = <A>(items: ReadonlyArray<A>): A[][] => Array.from({ length: Math.ceil(items.length / BATCH) }, (_, index) => items.slice(index * BATCH, (index + 1) * BATCH));

const literal = (path: string) => `:(literal)${path}`;

const listing = (git: Git, cwd: string, args: ReadonlyArray<string>, env?: Record<string, string>) =>
  Effect.gen(function* () {
    const ran = yield* git(cwd, args, env);
    const names = gitStdout(ran);
    if (names === undefined) return yield* gitFailure("Could not read the Instance's files", ran);
    return nulList(names);
  });

const UNFINISHED_STORE = /\.git\.[0-9a-f]+\.new$/;

const STALE_STORE_MS = 10 * 60_000;

const ensureStore = (git: Git, store: string) =>
  Effect.gen(function* () {
    if (existsSync(join(store, "objects"))) return;
    yield* Effect.promise(() => mkdir(dirname(store), { recursive: true }));
    const fresh = `${store}.${randomBytes(6).toString("hex")}.new`;
    const made = yield* git(dirname(store), ["init", "--bare", "--quiet", fresh]);
    const moved = gitOutput(made) !== undefined && (yield* Effect.promise(() => rename(fresh, store).then(() => true, () => false)));
    if (!moved) yield* Effect.promise(() => rm(fresh, { recursive: true, force: true }));
    if (!existsSync(join(store, "objects"))) return yield* gitFailure("Could not make the checkpoint store", made);
  });

export const sweepUnfinishedStores = async (folder: string): Promise<void> => {
  const names = await readdir(folder).catch(() => [] as string[]);
  await Promise.all(
    names
      .filter((name) => UNFINISHED_STORE.test(name))
      .map(async (name) => {
        const info = await lstat(join(folder, name)).catch(() => undefined);
        if (info !== undefined && Date.now() - info.mtimeMs > STALE_STORE_MS) await rm(join(folder, name), { recursive: true, force: true }).catch(() => undefined);
      }),
  );
};

const largeUntracked = (git: Git, at: CheckpointPlace) =>
  Effect.gen(function* () {
    const names = yield* listing(git, at.worktree, ["ls-files", "--others", "--exclude-standard", "-z", ...scope(at, [])]);
    const sizes = yield* Effect.promise(() => Promise.all(names.map(async (path) => ({ path, size: (await lstat(join(at.worktree, path)).catch(() => undefined))?.size ?? 0 }))));
    return sizes.filter((file) => file.size > CHECKPOINT_FILE_LIMIT).map((file) => file.path);
  });

const FOLDER_BUDGET = 20_000;

const hollowFolders = async (worktree: string, roots: ReadonlyArray<string>, ignored: ReadonlySet<string>): Promise<string[]> => {
  const found: string[] = [];
  let budget = FOLDER_BUDGET;
  const visit = async (path: string): Promise<boolean> => {
    if (ignored.has(`${path}/`) || budget-- <= 0) return false;
    const entries = await readdir(join(worktree, path), { withFileTypes: true }).catch(() => undefined);
    if (entries === undefined) return false;
    let hollow = true;
    for (const entry of entries) {
      if (!entry.isDirectory() || entry.name === ".git" || !(await visit(`${path}/${entry.name}`))) hollow = false;
    }
    if (hollow) found.push(path);
    return hollow;
  };
  for (const root of roots) await visit(root.replace(/\/$/, ""));
  return found.sort();
};

const emptyFolders = (git: Git, at: CheckpointPlace) =>
  Effect.gen(function* () {
    const untracked = yield* listing(git, at.worktree, ["ls-files", "--others", "--directory", "--exclude-standard", "-z", ...scope(at, [])]);
    const ignored = yield* listing(git, at.worktree, ["ls-files", "--others", "--ignored", "--directory", "--exclude-standard", "-z", ...scope(at, [])]);
    return yield* Effect.promise(() => hollowFolders(at.worktree, untracked.filter((path) => path.endsWith("/")), new Set(ignored)));
  });

const withStoreIndex = <A, E>(at: CheckpointPlace, run: (env: Record<string, string>) => Effect.Effect<A, E>) =>
  Effect.suspend(() => {
    const index = join(at.store, "index");
    const path = temporaryIndexIn(at.store);
    return Effect.gen(function* () {
      yield* Effect.promise(() => copyFile(index, path).catch(() => undefined));
      const result = yield* run({ ...objects(at.store), GIT_INDEX_FILE: path });
      yield* Effect.promise(() => rename(path, index).catch(() => undefined));
      return result;
    }).pipe(Effect.ensuring(Effect.promise(() => Promise.all([rm(path, { force: true }), rm(`${path}.lock`, { force: true })]))));
  });

const changeEntries = (git: Git, at: CheckpointPlace, args: ReadonlyArray<string>, paths: ReadonlyArray<string>, env: Record<string, string>) =>
  Effect.gen(function* () {
    for (const batch of batches(paths.map(literal))) {
      const ran = yield* git(at.worktree, [...args, "--", ...batch], env);
      if (gitOutput(ran) === undefined) return yield* gitFailure("Could not read the Instance's files", ran);
    }
  });

const exists = (worktree: string, path: string) => lstat(join(worktree, path)).then(() => true, () => false);

const UNCOMMITTED_REPOSITORY = "4b825dc642cb6eb9a060e54bf8d69288fbee4904";

const uncommittedRepositories = (git: Git, at: CheckpointPlace, skipped: ReadonlyArray<string>, env: Record<string, string>) =>
  Effect.gen(function* () {
    const others = (yield* listing(git, at.worktree, ["ls-files", "--others", "--exclude-standard", "-z", ...scope(at, skipped)], env)).filter((path) => path.endsWith("/")).map((path) => path.slice(0, -1));
    const held = (yield* listing(git, at.worktree, ["ls-files", "--stage", "-z"], env)).filter((entry) => entry.startsWith("160000 ")).map((entry) => entry.slice(entry.indexOf("\t") + 1));
    const found: string[] = [];
    for (const folder of [...new Set([...others, ...held])].sort()) {
      if (!existsSync(join(at.worktree, folder, ".git"))) continue;
      const head = yield* git(join(at.worktree, folder), ["rev-parse", "--verify", "--quiet", "HEAD"]);
      if (gitStdout(head) === undefined) found.push(folder);
    }
    return found;
  });

const snapshotTree = (git: Git, at: CheckpointPlace, skipped: ReadonlyArray<string>) =>
  Effect.gen(function* () {
    yield* ensureStore(git, at.store);
    const snapshot = withStoreIndex(at, (env) =>
      Effect.gen(function* () {
        const uncommitted = yield* uncommittedRepositories(git, at, skipped, env);
        const left = [...skipped, ...uncommitted];
        const added = yield* git(at.worktree, ["add", "-A", ...scope(at, left)], env);
        if (gitOutput(added) === undefined) return yield* gitFailure("Could not read the Instance's files", added);
        const held = new Set(yield* listing(git, at.worktree, ["ls-files", "-z"], env));
        const wanted = new Set([
          ...(yield* listing(git, at.worktree, ["ls-files", "--cached", "-z", ...scope(at, left)])),
          ...(yield* listing(git, at.worktree, ["ls-files", "--others", "--exclude-standard", "-z", ...scope(at, left)])).map((path) => path.replace(/\/$/, "")),
        ]);
        yield* changeEntries(git, at, ["rm", "--cached", "-f", "--quiet", "--ignore-unmatch"], [...held].filter((path) => !wanted.has(path)), env);
        const missing = yield* Effect.promise(async () => (await Promise.all([...wanted].filter((path) => !held.has(path)).map(async (path) => ((await exists(at.worktree, path)) ? [path] : [])))).flat());
        yield* changeEntries(git, at, ["add", "-f"], missing, env);
        for (const batch of batches(uncommitted)) {
          const marked = yield* git(at.worktree, ["update-index", "--add", "--replace", ...batch.flatMap((path) => ["--cacheinfo", `160000,${UNCOMMITTED_REPOSITORY},${path}`])], env);
          if (gitOutput(marked) === undefined) return yield* gitFailure("Could not record the Instance's files", marked);
        }
        const written = yield* git(at.worktree, ["write-tree"], env);
        const tree = gitStdout(written)?.trim();
        if (!tree) return yield* gitFailure("Could not record the Instance's files", written);
        return tree;
      }),
    );
    return yield* snapshot.pipe(Effect.catch(() => Effect.andThen(Effect.promise(() => rm(join(at.store, "index"), { force: true })), snapshot)));
  });

export const captureCheckpoint = (git: Git, at: CheckpointPlace, ref: string) =>
  Effect.gen(function* () {
    const skipped = yield* largeUntracked(git, at);
    const empty = yield* emptyFolders(git, at);
    const tree = yield* snapshotTree(git, at, skipped);
    const committed = yield* git(at.worktree, ["commit-tree", tree, "-m", checkpointMessage(skipped, empty)], { ...IDENTITY, ...objects(at.store) });
    const commit = gitStdout(committed)?.trim();
    if (!commit) return yield* gitFailure("Could not save the checkpoint", committed);
    const stored = yield* inStore(git, at.store, ["update-ref", ref, commit]);
    if (gitOutput(stored) === undefined) return yield* gitFailure("Could not save the checkpoint", stored);
  });

const checkpointCommit = (git: Git, at: CheckpointPlace, ref: string) =>
  Effect.gen(function* () {
    if (!existsSync(join(at.store, "objects"))) return yield* unframedError("not_found", CHECKPOINT_GONE);
    const commit = gitStdout(yield* inStore(git, at.store, ["rev-parse", "--verify", "--quiet", `${ref}^{commit}`]))?.trim();
    if (!commit) return yield* unframedError("not_found", CHECKPOINT_GONE);
    const message = gitStdout(yield* inStore(git, at.store, ["log", "-1", "--format=%B", commit])) ?? "";
    return { commit, skipped: skippedOf(message), empty: emptyFoldersOf(message) };
  });

export const dropCheckpoint = (git: Git, at: CheckpointPlace, ref: string) => Effect.asVoid(inStore(git, at.store, ["update-ref", "-d", ref]));

export const changesSince = (git: Git, at: CheckpointPlace, ref: string) =>
  Effect.gen(function* () {
    const checkpoint = yield* checkpointCommit(git, at, ref);
    const skipped = [...new Set([...checkpoint.skipped, ...(yield* largeUntracked(git, at))])];
    const now = yield* snapshotTree(git, at, skipped);
    const diffed = yield* git(at.worktree, ["diff-tree", "-r", "--no-renames", "--raw", "--no-abbrev", "-z", `${checkpoint.commit}^{tree}`, now, ...scope(at, skipped)], objects(at.store));
    const listed = gitStdout(diffed);
    if (listed === undefined) return yield* gitFailure("Could not compare the Instance with the checkpoint", diffed);
    return { commit: checkpoint.commit, empty: checkpoint.empty, files: parseRawDiff(listed) };
  });

const inside = (worktree: string, path: string): string | undefined => {
  const target = resolve(worktree, path);
  const back = relative(worktree, target);
  return back === "" || back.startsWith(`..${sep}`) || back === ".." ? undefined : target;
};

const removeEmptyParents = async (worktree: string, file: string, kept: ReadonlySet<string>): Promise<void> => {
  for (let folder = dirname(file); folder !== worktree && folder.startsWith(`${worktree}${sep}`) && !kept.has(folder); folder = dirname(folder)) {
    if (!(await rmdir(folder).then(() => true, () => false))) return;
  }
};

const restoreFrom = (git: Git, at: CheckpointPlace, commit: string, files: ReadonlyArray<CodeChange>) =>
  Effect.gen(function* () {
    for (const batch of batches(files.map((file) => literal(file.path)))) {
      const restored = yield* git(at.worktree, ["restore", `--source=${commit}`, "--worktree", "--", ...batch], objects(at.store));
      if (gitOutput(restored) === undefined) return yield* gitFailure("Could not roll the Instance back", restored);
    }
  });

const ignoredAmong = (git: Git, at: CheckpointPlace, paths: ReadonlyArray<string>) =>
  Effect.gen(function* () {
    const ignored: string[] = [];
    for (const batch of batches(paths)) {
      const listed = yield* git(at.worktree, ["ls-files", "--others", "--ignored", "--exclude-standard", "--directory", "-z", "--", ...batch.map(literal)]);
      const names = gitStdout(listed);
      if (names === undefined) return yield* gitFailure("Could not read the Instance's ignored files", listed);
      ignored.push(...nulList(names));
    }
    return (path: string) => ignored.some((entry) => entry === path || (entry.endsWith("/") && (path.startsWith(entry) || `${path}/` === entry)));
  });

const removeAdded = (worktree: string, target: string, kept: ReadonlySet<string>) =>
  Effect.flatMap(
    Effect.promise(() => rm(target, { force: true }).then(() => removeEmptyParents(worktree, target, kept)).then(() => undefined, (error: unknown) => (error instanceof Error ? error.message : String(error)))),
    (failure) => (failure === undefined ? Effect.void : unframedError("internal", `Could not roll the Instance back: ${failure}`)),
  );

const isIgnoreFile = (file: CodeChange) => file.path === ".gitignore" || file.path.endsWith("/.gitignore");

const depth = (file: CodeChange) => file.path.split("/").length;

const byPath = (a: CodeChange, b: CodeChange) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0);

export const rollBack = (git: Git, at: CheckpointPlace, ref: string) =>
  Effect.gen(function* () {
    const { commit, empty, files } = yield* changesSince(git, at, ref);
    const worktree = resolve(at.worktree);
    const kept = new Set(empty.map((folder) => resolve(worktree, folder)));
    const rollable = rollableFiles(files);
    const restored = rollable.filter((file) => file.change !== "added");
    const added = rollable.filter((file) => file.change === "added");
    const removed: CodeChange[] = [];
    const removeUnignored = (group: ReadonlyArray<CodeChange>) =>
      Effect.gen(function* () {
        const ignored = yield* ignoredAmong(git, at, group.map((file) => file.path));
        for (const file of group) {
          const target = inside(worktree, file.path);
          if (target === undefined || ignored(file.path)) continue;
          yield* removeAdded(worktree, target, kept);
          removed.push(file);
        }
      });
    yield* restoreFrom(git, at, commit, restored.filter(isIgnoreFile));
    const addedIgnores = added.filter(isIgnoreFile);
    for (const level of [...new Set(addedIgnores.map(depth))].sort((a, b) => a - b)) yield* removeUnignored(addedIgnores.filter((file) => depth(file) === level));
    yield* removeUnignored(added.filter((file) => !isIgnoreFile(file)));
    yield* restoreFrom(git, at, commit, restored.filter((file) => !isIgnoreFile(file)));
    return [...restored, ...removed].sort(byPath) satisfies ReadonlyArray<CodeChange>;
  });

export const dropLegacyCheckpoints = (git: Git, root: string, instance?: string) =>
  Effect.gen(function* () {
    const listed = gitStdout(yield* git(root, ["for-each-ref", "--format=%(refname)", instance === undefined ? `${CHECKPOINT_REFS}/` : instanceCheckpointRefs(instance)])) ?? "";
    for (const ref of listed.split("\n").map((line) => line.trim()).filter((line) => line !== "")) yield* git(root, ["update-ref", "-d", ref]);
  });

export const removeCheckpointStore = (store: string) =>
  Effect.promise(() => rm(store, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }).catch(() => undefined));

export const sweepCheckpointStore = (git: Git, store: string, keep: (ref: string) => boolean) =>
  Effect.gen(function* () {
    if (!existsSync(join(store, "objects"))) return;
    yield* Effect.promise(() => sweepTemporaryIndexes(store));
    const listed = gitStdout(yield* inStore(git, store, ["for-each-ref", "--format=%(objectname) %(refname)", `${CHECKPOINT_REFS}/`])) ?? "";
    for (const line of listed.split("\n").map((entry) => entry.trim()).filter((entry) => entry !== "")) {
      const [sha, ref] = [line.slice(0, line.indexOf(" ")), line.slice(line.indexOf(" ") + 1)];
      if (!keep(ref)) yield* inStore(git, store, ["update-ref", "-d", ref, sha]);
    }
    yield* inStore(git, store, ["prune", `--expire=${STALE_OBJECTS}`]);
  });
