import { randomBytes } from "node:crypto";
import { copyFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, isAbsolute, join } from "node:path";
import { unframedError, type UnframedError } from "@unframed/contracts";
import { excludedPathspecs, INSTANCE_REMOVED, NOT_A_REPOSITORY_PROJECT, parseNumstat, projectSlug, takeHomePathspecs } from "@unframed/domain";
import * as Effect from "effect/Effect";
import type { ProjectDatabase } from "../projectDatabase.ts";
import { gitFailure, gitOutput, gitStdout, type Git } from "../repositories/git.ts";
import type { Repositories } from "../repositories/layer.ts";
import type { Instances } from "./layer.ts";
import { readInstances } from "./tables.ts";

export interface PatchTarget {
  readonly worktree: string;
  readonly baseRef: string;
  readonly baseCommit: string;
  readonly setupFiles: ReadonlyArray<string>;
}

export interface InstanceTarget extends PatchTarget {
  readonly slug: string;
  readonly branch: string;
  readonly pathspec: ReadonlyArray<string>;
  readonly baseBranch: string;
}

export const resolveInstanceTarget = (
  services: { readonly repositories: Repositories["Service"]; readonly instances: Instances["Service"]; readonly database: ProjectDatabase["Service"] },
  project: string,
  id: string,
) =>
  Effect.gen(function* () {
    const slug = projectSlug(project);
    const repository = yield* services.repositories.read(slug);
    if (repository === undefined) return yield* unframedError("bad_request", NOT_A_REPOSITORY_PROJECT);
    const instance = yield* services.instances.status(slug, id);
    if (instance.state === "removed") return yield* unframedError("conflict", INSTANCE_REMOVED);
    const stored = (yield* services.database.peek(slug, readInstances))?.find((candidate) => candidate.id === id);
    const setupFiles = repository.setup?.files ?? [];
    return {
      slug,
      worktree: instance.worktree,
      branch: instance.branch,
      baseRef: instance.baseRef,
      baseCommit: stored?.baseCommit ?? instance.baseRef,
      setupFiles,
      pathspec: ["--", ".", ...excludedPathspecs(setupFiles)],
      baseBranch: repository.baseBranch,
    } satisfies InstanceTarget;
  });

export interface InstancePatch {
  readonly base: string;
  readonly files: ReadonlyArray<{ readonly path: string; readonly additions: number; readonly deletions: number; readonly binary: boolean }>;
  readonly patch: string;
}

export const mergeBaseOf = (git: Git, at: { readonly worktree: string; readonly baseRef: string; readonly baseCommit: string }) =>
  Effect.gen(function* () {
    for (const ref of [at.baseRef, at.baseCommit]) {
      const found = gitOutput(yield* git(at.worktree, ["merge-base", "HEAD", ref]))?.trim();
      if (found) return found;
    }
    return at.baseCommit;
  });

export const withTemporaryIndex = <A>(git: Git, worktree: string, run: (env: Record<string, string>) => Effect.Effect<A, UnframedError>) =>
  Effect.gen(function* () {
    const real = gitOutput(yield* git(worktree, ["rev-parse", "--git-path", "index"]))?.trim();
    const realIndex = real && (isAbsolute(real) ? real : join(worktree, real));
    const path = join(realIndex ? dirname(realIndex) : tmpdir(), `unframed-index-${randomBytes(6).toString("hex")}`);
    if (realIndex) yield* Effect.promise(() => copyFile(realIndex, path).catch(() => undefined));
    return yield* run({ GIT_INDEX_FILE: path }).pipe(Effect.ensuring(Effect.promise(() => Promise.all([rm(path, { force: true }), rm(`${path}.lock`, { force: true })]))));
  });

export const stagedDiff = (git: Git, at: { readonly worktree: string; readonly base: string; readonly pathspec: ReadonlyArray<string>; readonly binary: boolean; readonly failure: string }) =>
  withTemporaryIndex(git, at.worktree, (env) =>
    Effect.gen(function* () {
      const added = yield* git(at.worktree, ["add", "-A", ...at.pathspec], env);
      if (gitOutput(added) === undefined) return yield* gitFailure("Could not read the Instance's changes", added);
      const numstat = yield* git(at.worktree, ["diff", "--cached", "--no-renames", "--numstat", "-z", at.base, ...at.pathspec], env);
      const patch = yield* git(at.worktree, ["diff", "--cached", "--no-renames", ...(at.binary ? ["--binary"] : []), "--no-color", "--no-ext-diff", "--src-prefix=a/", "--dst-prefix=b/", at.base, ...at.pathspec], env);
      const numstatText = gitStdout(numstat);
      const patchText = gitStdout(patch);
      if (numstatText === undefined) return yield* gitFailure(at.failure, numstat);
      if (patchText === undefined) return yield* gitFailure(at.failure, patch);
      return { files: parseNumstat(numstatText), patch: patchText };
    }),
  );

export const instancePatch = (git: Git, at: PatchTarget) =>
  Effect.gen(function* () {
    const base = yield* mergeBaseOf(git, at);
    const staged = yield* stagedDiff(git, { worktree: at.worktree, base, pathspec: ["--", ".", ...excludedPathspecs(at.setupFiles), ...takeHomePathspecs], binary: true, failure: "Could not export the Instance's changes" });
    return { base, ...staged } satisfies InstancePatch;
  });
