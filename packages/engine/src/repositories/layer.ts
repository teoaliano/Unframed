import { existsSync } from "node:fs";
import { realpath, stat } from "node:fs/promises";
import { isAbsolute } from "node:path";
import { UnframedError, unframedError, type Instance, type ProjectKind, type Repository } from "@unframed/contracts";
import {
  DIFFERENT_REPOSITORY,
  NO_GIT,
  NOT_A_FOLDER,
  NOT_A_REPOSITORY,
  NOT_A_REPOSITORY_PROJECT,
  SETUP_WARNING_UNKNOWN,
  freeProjectSlug,
  gitRoots,
  hasUncommittedChanges,
  projectSlug,
  repositoryProjectName,
  repositoryStatus,
} from "@unframed/domain";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { errorText } from "../log.ts";
import { activity } from "../activity.ts";
import { Instances } from "../instances/layer.ts";
import { LoginShell } from "../loginShell.ts";
import { ProjectDatabase } from "../projectDatabase.ts";
import { Projects } from "../projects.ts";
import { gitOutput as output, makeGit } from "./git.ts";
import { readKind, readRepository, readRepositoryProject, writeRepository, type StoredRepository } from "./tables.ts";
import { readInstances } from "../instances/tables.ts";

export interface AddedRepository {
  readonly name: string;
  readonly repository: Repository;
  readonly uncommitted: boolean;
  readonly instance: Instance;
  readonly existing: boolean;
  readonly placed: boolean;
}

export class Repositories extends Context.Service<
  Repositories,
  {
    readonly kinds: (projects: ReadonlyArray<string>) => Effect.Effect<Record<string, ProjectKind>>;
    readonly read: (project: string) => Effect.Effect<Repository | undefined>;
    readonly add: (path: string, name?: string) => Effect.Effect<AddedRepository, UnframedError>;
    readonly update: (project: string, change: (stored: StoredRepository) => StoredRepository) => Effect.Effect<Repository, UnframedError>;
    readonly locate: (project: string, path: string) => Effect.Effect<Repository, UnframedError>;
    readonly dismissWarning: (project: string, warning: string) => Effect.Effect<Repository, UnframedError>;
  }
>()("unframed/engine/Repositories") {}

const asRepository = (stored: StoredRepository): Repository => ({
  ...stored,
  status: repositoryStatus(stored.status, existsSync(stored.root)),
});

export const repositoriesLayer = Layer.effect(
  Repositories,
  Effect.gen(function* () {
    const database = yield* ProjectDatabase;
    const projects = yield* Projects;
    const instances = yield* Instances;
    const git = makeGit(yield* LoginShell);

    const kinds = (names: ReadonlyArray<string>) =>
      Effect.map(
        Effect.forEach(names, (name) => Effect.map(database.peek(name, readKind), (kind) => [name, kind ?? "whiteboard"] as const)),
        (entries) => Object.fromEntries(entries),
      );

    const read = (project: string) =>
      Effect.map(database.peek(project, readRepositoryProject), (stored) => (stored === undefined ? undefined : asRepository(stored)));

    const folderOf = (path: string) =>
      Effect.tryPromise({
        try: async () => {
          if (!isAbsolute(path)) return undefined;
          const real = await realpath(path).catch(() => undefined);
          if (real === undefined) return undefined;
          return (await stat(real)).isDirectory() ? real : undefined;
        },
        catch: (error) => unframedError("internal", `Could not read that folder: ${errorText(error)}`),
      });

    const repositoryAt = (path: string) =>
      Effect.gen(function* () {
        const folder = yield* folderOf(path.trim());
        if (folder === undefined) return yield* unframedError("bad_request", NOT_A_FOLDER);
        const roots = yield* git(folder, ["rev-parse", "--path-format=absolute", "--show-toplevel", "--git-common-dir"]);
        if (roots.kind === "not_found") return yield* unframedError("unavailable", NO_GIT);
        const found = gitRoots(output(roots) ?? "");
        if (found === undefined) return yield* unframedError("bad_request", NOT_A_REPOSITORY);
        return found;
      });

    const holderOf = (root: string) =>
      Effect.gen(function* () {
        for (const project of yield* projects.list) {
          const stored = yield* database.peek(project, readRepositoryProject);
          if (stored?.root === root) return project;
        }
        return undefined;
      });

    const reopen = (project: string, uncommitted: boolean) =>
      Effect.gen(function* () {
        const repository = yield* read(project);
        if (repository === undefined) return yield* unframedError("bad_request", NOT_A_REPOSITORY_PROJECT);
        const current = (yield* instances.list(project)).filter((instance) => instance.state !== "removed");
        const kept = current[0];
        const instance = kept ?? (yield* instances.create(project, {}));
        return { name: project, repository, uncommitted, instance, existing: true, placed: kept === undefined };
      });

    const add = (path: string, name?: string) =>
      Effect.gen(function* () {
        const found = yield* repositoryAt(path);
        const branch = output(yield* git(found.root, ["symbolic-ref", "--quiet", "--short", "HEAD"]))?.trim();
        const baseBranch = branch || output(yield* git(found.root, ["rev-parse", "HEAD"]))?.trim() || "HEAD";
        const uncommitted = hasUncommittedChanges(output(yield* git(found.root, ["status", "--porcelain"])) ?? "");
        const holder = yield* holderOf(found.root);
        if (holder !== undefined) return yield* reopen(holder, uncommitted);
        const given = name !== undefined && projectSlug(name) !== "";
        const slug = yield* projects.create(given ? name : freeProjectSlug(repositoryProjectName(found.root), yield* projects.list));
        const stored: StoredRepository = {
          root: found.root,
          gitCommonDir: found.gitCommonDir,
          baseBranch,
          status: "setting-up",
          setup: null,
          addedAt: new Date().toISOString(),
          setupChat: null,
        };
        const handle = yield* database.open(slug);
        yield* Effect.try({
          try: () => writeRepository(handle.db, stored),
          catch: (error) => unframedError("internal", `Could not save the repository: ${errorText(error)}`),
        });
        const instance = yield* instances.create(slug, {});
        return { name: slug, repository: asRepository(stored), uncommitted, instance, existing: false, placed: true };
      });

    const update = (project: string, change: (stored: StoredRepository) => StoredRepository) =>
      Effect.gen(function* () {
        const slug = projectSlug(project);
        const known = slug === "" ? undefined : yield* database.peek(slug, readRepositoryProject);
        if (known === undefined) return yield* unframedError("bad_request", NOT_A_REPOSITORY_PROJECT);
        const { db } = yield* database.open(slug);
        return yield* Effect.try({
          try: () => {
            const before = readRepository(db) ?? known;
            const next = change(before);
            writeRepository(db, next);
            if (before.status !== next.status) activity("setup.status", { project: slug, from: before.status, to: next.status });
            return asRepository(next);
          },
          catch: (error) => unframedError("internal", `Could not save the repository: ${errorText(error)}`),
        });
      });

    const locate = (project: string, path: string) =>
      Effect.gen(function* () {
        const slug = projectSlug(project);
        if ((yield* read(slug)) === undefined) return yield* unframedError("bad_request", NOT_A_REPOSITORY_PROJECT);
        const found = yield* repositoryAt(path);
        const known = (yield* database.peek(slug, readInstances)) ?? [];
        for (const commit of new Set(known.map((instance) => instance.baseCommit))) {
          if (output(yield* git(found.root, ["cat-file", "-e", `${commit}^{commit}`])) === undefined) return yield* unframedError("bad_request", DIFFERENT_REPOSITORY);
        }
        const worktrees = known.filter((instance) => instance.removedAt === null && existsSync(instance.worktree)).map((instance) => instance.worktree);
        if (worktrees.length > 0) yield* git(found.root, ["worktree", "repair", ...worktrees]);
        yield* git(found.root, ["worktree", "prune"]);
        return yield* update(slug, (stored) => ({ ...stored, root: found.root, gitCommonDir: found.gitCommonDir }));
      });

    const dismissWarning = (project: string, warning: string) =>
      Effect.gen(function* () {
        const current = yield* read(projectSlug(project));
        if (current === undefined) return yield* unframedError("bad_request", NOT_A_REPOSITORY_PROJECT);
        const setup = current.setup;
        if (setup === null || !setup.warnings.includes(warning)) return yield* unframedError("bad_request", SETUP_WARNING_UNKNOWN);
        return yield* update(project, (stored) =>
          stored.setup === null ? stored : { ...stored, setup: { ...stored.setup, dismissed: [...new Set([...(stored.setup.dismissed ?? []), warning])] } },
        );
      });

    return Repositories.of({ kinds, read, add, update, locate, dismissWarning });
  }),
);
