import { unframedError } from "@unframed/contracts";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { mergeExclude } from "@unframed/domain";
import * as Effect from "effect/Effect";
import { runCommand, type Spawned, type SpawnSetup } from "../loginShell.ts";

const GIT_TIMEOUT_MS = 60_000;

export type Git = (cwd: string, args: ReadonlyArray<string>, extraEnv?: Record<string, string>) => Effect.Effect<Spawned>;

export const makeGit =
  (loginShell: { readonly setup: Effect.Effect<SpawnSetup>; readonly resolve: (command: string) => Effect.Effect<string> }): Git =>
  (cwd, args, extraEnv = {}) =>
    Effect.flatMap(Effect.all([loginShell.setup, loginShell.resolve("git")]), ([{ env }, executable]) =>
      Effect.promise(() => runCommand(executable, args, { ...env, GIT_OPTIONAL_LOCKS: "0", GIT_TERMINAL_PROMPT: "0", ...extraEnv }, GIT_TIMEOUT_MS, cwd)),
    );

export const gitOutput = (ran: Spawned): string | undefined => (ran.kind === "exited" && ran.code === 0 ? ran.output : undefined);

export const gitStdout = (ran: Spawned): string | undefined => (ran.kind === "exited" && ran.code === 0 ? (ran.stdout ?? ran.output) : undefined);

export const worktreeGitDir = async (worktree: string): Promise<string> => {
  const dotGit = join(worktree, ".git");
  const pointer = await readFile(dotGit, "utf8")
    .then((text) => /^gitdir:\s*(.+?)\s*$/m.exec(text)?.[1])
    .catch(() => undefined);
  return pointer === undefined ? dotGit : resolve(worktree, pointer);
};

const excludeWrites = new Map<string, Promise<void>>();

const addToExclude = async (exclude: string, files: ReadonlyArray<string>) => {
  const existing = await readFile(exclude, "utf8").catch(() => "");
  const merged = mergeExclude(existing, files.map((file) => `/${file}`));
  if (merged === existing) return;
  await mkdir(dirname(exclude), { recursive: true });
  await writeFile(exclude, merged);
};

export const excludeFromGit = (gitCommonDir: string, files: ReadonlyArray<string>): Promise<void> => {
  const exclude = resolve(gitCommonDir, "info", "exclude");
  const written = (excludeWrites.get(exclude) ?? Promise.resolve()).then(() => addToExclude(exclude, files));
  const settled = written.catch(() => undefined);
  excludeWrites.set(exclude, settled);
  void settled.then(() => {
    if (excludeWrites.get(exclude) === settled) excludeWrites.delete(exclude);
  });
  return written;
};

export const gitFailure = (what: string, ran: { readonly kind: string; readonly output?: string }) => unframedError("internal", `${what}: ${ran.output?.trim() || ran.kind}`);
