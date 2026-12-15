import { createHash } from "node:crypto";
import { stat } from "node:fs/promises";
import { join } from "node:path";
import { countsAsChange, MOCKS_FOLDER } from "@unframed/domain";
import * as Effect from "effect/Effect";
import { changedPaths, gitStdout, nulList, type Git } from "../repositories/git.ts";

const ignoredFiles = (git: Git, worktree: string) =>
  Effect.gen(function* () {
    const top = nulList(gitStdout(yield* git(worktree, ["ls-files", "-z", "--others", "--ignored", "--exclude-standard", "--directory"])));
    const mocks = nulList(gitStdout(yield* git(worktree, ["ls-files", "-z", "--others", "--ignored", "--exclude-standard", "--", MOCKS_FOLDER])));
    return [...new Set([...top.filter((name) => !name.endsWith("/") && countsAsChange(name)), ...mocks])].sort();
  });

export const worktreeRevision = (git: Git, worktree: string): Effect.Effect<string | undefined> =>
  Effect.gen(function* () {
    const head = gitStdout(yield* git(worktree, ["rev-parse", "HEAD"]))?.trim();
    const changed = yield* Effect.orElseSucceed(changedPaths(git, worktree, "HEAD"), () => undefined);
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
