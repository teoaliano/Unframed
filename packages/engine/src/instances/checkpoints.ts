import { lstat, rm, rmdir } from "node:fs/promises";
import { dirname, join, relative, resolve, sep } from "node:path";
import { unframedError, type CodeChange } from "@unframed/contracts";
import { CHECKPOINT_FILE_LIMIT, CHECKPOINT_GONE, checkpointMessage, excludedPathspecs, instanceCheckpointRefs, parseNameStatus, skippedOf, takeHomePathspecs } from "@unframed/domain";
import * as Effect from "effect/Effect";
import { gitFailure, gitOutput, gitStdout, nulList, type Git } from "../repositories/git.ts";
import { withTemporaryIndex } from "./instancePatch.ts";

export interface CheckpointPlace {
  readonly worktree: string;
  readonly pathspec: ReadonlyArray<string>;
}

const IDENTITY = { GIT_AUTHOR_NAME: "Unframed", GIT_AUTHOR_EMAIL: "unframed@localhost", GIT_COMMITTER_NAME: "Unframed", GIT_COMMITTER_EMAIL: "unframed@localhost" };

const scope = (at: CheckpointPlace, skipped: ReadonlyArray<string>) => [...at.pathspec, ...takeHomePathspecs, ...excludedPathspecs(skipped)];

const largeUntracked = (git: Git, at: CheckpointPlace) =>
  Effect.gen(function* () {
    const listed = yield* git(at.worktree, ["ls-files", "--others", "--exclude-standard", "-z", ...scope(at, [])]);
    const names = gitStdout(listed);
    if (names === undefined) return yield* gitFailure("Could not read the Instance's files", listed);
    const sizes = yield* Effect.promise(() => Promise.all(nulList(names).map(async (path) => ({ path, size: (await lstat(join(at.worktree, path)).catch(() => undefined))?.size ?? 0 }))));
    return sizes.filter((file) => file.size > CHECKPOINT_FILE_LIMIT).map((file) => file.path);
  });

const snapshotTree = (git: Git, at: CheckpointPlace, skipped: ReadonlyArray<string>) =>
  withTemporaryIndex(git, at.worktree, (env) =>
    Effect.gen(function* () {
      const added = yield* git(at.worktree, ["add", "-A", ...scope(at, skipped)], env);
      if (gitOutput(added) === undefined) return yield* gitFailure("Could not read the Instance's files", added);
      const written = yield* git(at.worktree, ["write-tree"], env);
      const tree = gitStdout(written)?.trim();
      if (!tree) return yield* gitFailure("Could not record the Instance's files", written);
      return tree;
    }),
  );

export const captureCheckpoint = (git: Git, at: CheckpointPlace, ref: string) =>
  Effect.gen(function* () {
    const skipped = yield* largeUntracked(git, at);
    const tree = yield* snapshotTree(git, at, skipped);
    const head = gitStdout(yield* git(at.worktree, ["rev-parse", "--verify", "--quiet", "HEAD"]))?.trim();
    const committed = yield* git(at.worktree, ["commit-tree", tree, ...(head ? ["-p", head] : []), "-m", checkpointMessage(skipped)], IDENTITY);
    const commit = gitStdout(committed)?.trim();
    if (!commit) return yield* gitFailure("Could not save the checkpoint", committed);
    const stored = yield* git(at.worktree, ["update-ref", ref, commit]);
    if (gitOutput(stored) === undefined) return yield* gitFailure("Could not save the checkpoint", stored);
    return commit;
  });

const checkpointCommit = (git: Git, at: CheckpointPlace, ref: string) =>
  Effect.gen(function* () {
    const commit = gitStdout(yield* git(at.worktree, ["rev-parse", "--verify", "--quiet", `${ref}^{commit}`]))?.trim();
    if (!commit) return yield* unframedError("not_found", CHECKPOINT_GONE);
    const message = gitStdout(yield* git(at.worktree, ["log", "-1", "--format=%B", commit])) ?? "";
    return { commit, skipped: skippedOf(message) };
  });

export const changesSince = (git: Git, at: CheckpointPlace, ref: string) =>
  Effect.gen(function* () {
    const checkpoint = yield* checkpointCommit(git, at, ref);
    const skipped = [...new Set([...checkpoint.skipped, ...(yield* largeUntracked(git, at))])];
    const now = yield* snapshotTree(git, at, skipped);
    const diffed = yield* git(at.worktree, ["diff-tree", "-r", "--no-renames", "--name-status", "-z", `${checkpoint.commit}^{tree}`, now, ...scope(at, skipped)]);
    const listed = gitStdout(diffed);
    if (listed === undefined) return yield* gitFailure("Could not compare the Instance with the checkpoint", diffed);
    return { commit: checkpoint.commit, files: parseNameStatus(listed) };
  });

const inside = (worktree: string, path: string): string | undefined => {
  const target = resolve(worktree, path);
  const back = relative(worktree, target);
  return back === "" || back.startsWith(`..${sep}`) || back === ".." ? undefined : target;
};

const removeEmptyParents = async (worktree: string, file: string): Promise<void> => {
  for (let folder = dirname(file); folder !== worktree && folder.startsWith(`${worktree}${sep}`); folder = dirname(folder)) {
    if (!(await rmdir(folder).then(() => true, () => false))) return;
  }
};

const RESTORE_BATCH = 100;

export const rollBack = (git: Git, at: CheckpointPlace, ref: string) =>
  Effect.gen(function* () {
    const { commit, files } = yield* changesSince(git, at, ref);
    const worktree = resolve(at.worktree);
    for (const file of files.filter((candidate) => candidate.change === "added")) {
      const target = inside(worktree, file.path);
      if (target === undefined) continue;
      yield* Effect.promise(() => rm(target, { force: true }).then(() => removeEmptyParents(worktree, target)));
    }
    const restore = files.filter((candidate) => candidate.change !== "added").map((file) => `:(literal)${file.path}`);
    for (let start = 0; start < restore.length; start += RESTORE_BATCH) {
      const restored = yield* git(at.worktree, ["restore", `--source=${commit}`, "--worktree", "--", ...restore.slice(start, start + RESTORE_BATCH)]);
      if (gitOutput(restored) === undefined) return yield* gitFailure("Could not roll the Instance back", restored);
    }
    return files satisfies ReadonlyArray<CodeChange>;
  });

export const forgetCheckpoint = (git: Git, worktree: string, ref: string) => Effect.asVoid(git(worktree, ["update-ref", "-d", ref]));

export const pruneCheckpoints = (git: Git, root: string, instance: string) =>
  Effect.gen(function* () {
    const listed = gitStdout(yield* git(root, ["for-each-ref", "--format=%(refname)", instanceCheckpointRefs(instance)])) ?? "";
    for (const ref of listed.split("\n").map((line) => line.trim()).filter((line) => line !== "")) yield* git(root, ["update-ref", "-d", ref]);
  });
