import { createHash } from "node:crypto";
import { stat } from "node:fs/promises";
import { join } from "node:path";
import { countsAsChange, MOCKS_FOLDER } from "@unframed/domain";
import * as Effect from "effect/Effect";
import { gitStdout, type Git } from "../repositories/git.ts";

const listed = (text: string | undefined): string[] => (text ?? "").split("\0").filter((name) => name !== "");

const ignoredFiles = (git: Git, worktree: string) =>
  Effect.gen(function* () {
    const top = listed(gitStdout(yield* git(worktree, ["ls-files", "-z", "--others", "--ignored", "--exclude-standard", "--directory"])));
    const mocks = listed(gitStdout(yield* git(worktree, ["ls-files", "-z", "--others", "--ignored", "--exclude-standard", "--", MOCKS_FOLDER])));
    return [...new Set([...top.filter((name) => !name.endsWith("/") && countsAsChange(name)), ...mocks])].sort();
  });

const changedFiles = (git: Git, worktree: string) =>
  Effect.gen(function* () {
    const tracked = gitStdout(yield* git(worktree, ["diff", "--no-renames", "--name-only", "-z", "HEAD"]));
    const untracked = gitStdout(yield* git(worktree, ["ls-files", "-z", "--others", "--exclude-standard"]));
    if (tracked === undefined || untracked === undefined) return undefined;
    return [...new Set([...listed(tracked), ...listed(untracked)])].sort();
  });

export const worktreeRevision = (git: Git, worktree: string): Effect.Effect<string | undefined> =>
  Effect.gen(function* () {
    const head = gitStdout(yield* git(worktree, ["rev-parse", "HEAD"]))?.trim();
    const changed = yield* changedFiles(git, worktree);
    if (!head || changed === undefined) return undefined;
    const hash = createHash("sha256").update(head);
    const stamp = (name: string) =>
      Effect.map(
        Effect.promise(() => stat(join(worktree, name)).catch(() => undefined)),
        (info) => void hash.update(`\n${name}\0${info === undefined ? "gone" : `${info.size}\0${info.mtimeMs}`}`),
      );
    for (const name of changed) yield* stamp(name);
    hash.update("\n--ignored--");
    for (const name of yield* ignoredFiles(git, worktree)) yield* stamp(name);
    return hash.digest("hex").slice(0, 40);
  });
