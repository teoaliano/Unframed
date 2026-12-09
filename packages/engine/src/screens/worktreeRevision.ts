import { createHash } from "node:crypto";
import { stat } from "node:fs/promises";
import { join } from "node:path";
import { countsAsChange, MOCKS_FOLDER } from "@unframed/domain";
import * as Effect from "effect/Effect";
import { withTemporaryIndex } from "../instances/instancePatch.ts";
import { gitOutput, gitStdout, type Git } from "../repositories/git.ts";

const listed = (text: string | undefined): string[] => (text ?? "").split("\0").filter((name) => name !== "");

const ignoredFiles = (git: Git, worktree: string) =>
  Effect.gen(function* () {
    const top = listed(gitStdout(yield* git(worktree, ["ls-files", "-z", "--others", "--ignored", "--exclude-standard", "--directory"])));
    const mocks = listed(gitStdout(yield* git(worktree, ["ls-files", "-z", "--others", "--ignored", "--exclude-standard", "--", MOCKS_FOLDER])));
    return [...new Set([...top.filter((name) => !name.endsWith("/") && countsAsChange(name)), ...mocks])].sort();
  });

export const worktreeRevision = (git: Git, worktree: string): Effect.Effect<string | undefined> =>
  Effect.gen(function* () {
    const tree = yield* Effect.orElseSucceed(
      withTemporaryIndex(git, worktree, (env) =>
        Effect.gen(function* () {
          if (gitOutput(yield* git(worktree, ["add", "-A"], env)) === undefined) return undefined;
          return gitStdout(yield* git(worktree, ["write-tree"], env))?.trim() || undefined;
        }),
      ),
      () => undefined,
    );
    if (tree === undefined) return undefined;
    const hash = createHash("sha256").update(tree);
    for (const name of yield* ignoredFiles(git, worktree)) {
      const info = yield* Effect.promise(() => stat(join(worktree, name)).catch(() => undefined));
      hash.update(`\n${name}\0${info === undefined ? "gone" : `${info.size}\0${info.mtimeMs}`}`);
    }
    return hash.digest("hex").slice(0, 40);
  });
