import { readdir } from "node:fs/promises";
import { join } from "node:path";
import { NodeRuns } from "../nodes/nodeRuns.ts";
import { MediaStore } from "../media/mediaStore.ts";
import type { ClientChatCommand, ShellStreamItem, ThreadSearchMatch, ThreadStreamItem, TurnDiff } from "@unframed/contracts";
import { UnframedError, unframedError } from "@unframed/contracts";
import { defaultModel, noPagesInRepository, OUTSIDE_ANALYSIS_TOOLS, NO_SETUP_OPEN, NOT_A_REPOSITORY_PROJECT, WHITEBOARD_ONLY_TOOLS, projectSlug, REJECTION_NEEDS_NOTE, SETUP_FIRST_MESSAGE, SETUP_PLACED, fixSetupWarningInstruction, setupRejection, type AgentProvider, type ClientCommand } from "@unframed/domain";
import type { Repository } from "@unframed/contracts";
import { randomUUID } from "node:crypto";
import { SetupTools } from "../repositories/setupTools.ts";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Queue from "effect/Queue";
import { CanvasRooms } from "../canvas/rooms.ts";
import type { Route } from "../http/api.ts";
import { errorText, logInfo } from "../log.ts";
import { activity } from "../activity.ts";
import { OpenProjects } from "../openProjects.ts";
import { ProjectDatabase } from "../projectDatabase.ts";
import { Config } from "../services.ts";
import { SettingsStore } from "../settingsStore.ts";
import { AttachmentRefused } from "./attachmentStore.ts";
import { realAdapter } from "./adapters/real.ts";
import { ProviderDetection } from "./detection.ts";
import { mcpRoute, refusal, type OutsideProject } from "./mcp.ts";
import { AgentConnections } from "../agentConnections/layer.ts";
import { SelectionHub } from "../selection/liveSelection.ts";
import { Runs } from "../runs/runs.ts";
import { Catalogue } from "../openRouter/catalogue.ts";
import { VideoCatalogue } from "../openRouter/videoCatalogue.ts";
import { RenderJobs } from "../video/renderJobs.ts";
import * as Fiber from "effect/Fiber";
import * as Stream from "effect/Stream";
import { PreferencesStore } from "../preferencesStore.ts";
import { Projects } from "../projects.ts";
import { checkpointRef, checkpointStorePath, GENERATION_PROVIDERS, providerKeysOf } from "@unframed/domain";
import { providerCatalogues } from "../runs/providers.ts";
import { AgentRuntime, DispatchError } from "./runtime.ts";
import { ArtifactTools } from "../artifacts/artifactTools.ts";
import { ComponentTools } from "../artifacts/componentTools.ts";
import { Artifacts } from "../artifacts/layer.ts";
import { PreviewTools } from "../artifacts/previewTools.ts";
import { openShell, openThread } from "./subscriptions.ts";
import { Instances } from "../instances/layer.ts";
import { InstanceTools } from "../instances/instanceTools.ts";
import { chromeStateProver } from "../screens/screenState.ts";
import { Repositories } from "../repositories/layer.ts";
import { isScreenShape } from "../screens/firstScreen.ts";
import { AnalysisTools } from "../repositories/analysisTools.ts";
import { analyseWorktree } from "../repositories/analysis.ts";
import { makeGit } from "../repositories/git.ts";
import { LoginShell } from "../loginShell.ts";
import { instancePatch, resolveInstanceTarget } from "../instances/instancePatch.ts";
import { captureCheckpoint, changesSince, checkpointPlace, dropCheckpoint, dropLegacyCheckpoints, removeCheckpointStore, sweepCheckpointStore, sweepUnfinishedStores } from "../instances/checkpoints.ts";
import { chromeFreezer, chromeRestoreProver } from "../screens/frozenStates.ts";

export class Agents extends Context.Service<
  Agents,
  {
    readonly runtime: AgentRuntime;
    readonly dispatch: (command: ClientChatCommand) => Effect.Effect<{ sequence: number }, UnframedError>;
    readonly subscribeShell: (projectId: string, afterSequence: number | undefined) => Stream.Stream<ShellStreamItem, UnframedError>;
    readonly subscribeThread: (projectId: string, threadId: string, afterSequence: number | undefined) => Stream.Stream<ThreadStreamItem, UnframedError>;
    readonly searchThreads: (projectId: string, query: string, limit: number | undefined) => Effect.Effect<{ matches: ReadonlyArray<ThreadSearchMatch> }, UnframedError>;
    readonly turnDiff: (input: { projectId: string; threadId: string; fromTurnCount: number; toTurnCount: number; ignoreWhitespace?: boolean }) => Effect.Effect<TurnDiff, UnframedError>;
    readonly createUploadUrl: (input: { name: string; mimeType: string; sizeBytes: number }) => Effect.Effect<{ relativeUrl: string; expiresAt: string }, UnframedError>;
    readonly routes: ReadonlyArray<Route>;
    readonly attachmentRoutes: ReadonlyArray<Route>;
    readonly openSetup: (project: string, warning?: string) => Effect.Effect<string | null, UnframedError>;
    readonly confirmLogin: (project: string) => Effect.Effect<boolean>;
    readonly setupVerdict: (project: string, accepted: boolean, note: string | undefined) => Effect.Effect<Repository, UnframedError>;
    readonly showStates: (project: string, shape: string) => Effect.Effect<{ readonly placed: number; readonly cases: number; readonly route: string }, UnframedError>;
    readonly writeText: (input: { readonly projectDir: string; readonly system: string; readonly prompt: string }) => Effect.Effect<string | undefined>;
  }
>()("unframed/engine/Agents") {}

const toUnframed = (error: unknown): UnframedError => {
  if (error instanceof UnframedError) return error;
  if (error instanceof DispatchError) return unframedError(error.code, error.message);
  return unframedError("internal", `The chat store failed: ${errorText(error)}`);
};

export const agentsLayer = Layer.effect(
  Agents,
  Effect.gen(function* () {
    const config = yield* Config;
    const settings = yield* SettingsStore;
    const database = yield* ProjectDatabase;
    const openProjects = yield* OpenProjects;
    const rooms = yield* CanvasRooms;
    const detection = yield* ProviderDetection;
    const { previewPort } = yield* settings.view;
    const artifacts = yield* Artifacts;
    const connections = yield* AgentConnections;
    const projects = yield* Projects;
    const preferences = yield* PreferencesStore;
    const instances = yield* Instances;
    const repositories = yield* Repositories;
    const loginShell = yield* LoginShell;
    const git = makeGit(loginShell);
    const context = yield* Effect.context<never>();
    const run = <A, E>(effect: Effect.Effect<A, E>): Promise<A> =>
      Effect.runPromiseWith(context)(effect).catch((error: unknown) => {
        throw error instanceof UnframedError ? new Error(error.message) : error;
      });

    const outsideProjects = (): Promise<ReadonlyArray<OutsideProject>> =>
      run(
        Effect.gen(function* () {
          const names = yield* projects.list;
          const prefs = yield* preferences.get(["project.active"]);
          const active = typeof prefs["project.active"] === "string" ? prefs["project.active"] : undefined;
          const kinds = yield* repositories.kinds(names);
          const entries: OutsideProject[] = [];
          for (const name of [...names].sort()) {
            const folder = yield* projects.folder(name);
            if (folder !== undefined) entries.push({ name, kind: kinds[name] ?? "whiteboard", folder, active: name === active });
          }
          return entries;
        }),
      );

    const repositoriesOn = config.features.has("repositories");
    const instanceTarget = (project: string, id: string) => resolveInstanceTarget({ repositories, instances, database }, project, id);
    const checkpointAt = (project: string, id: string) => Effect.map(instanceTarget(project, id), (at) => checkpointPlace(config.dataDir, id, at));
    const instanceTools = new InstanceTools({
      create: (project, options) => run(instances.create(project, options)),
      remove: (project, id, options) => run(instances.remove(project, id, options)),
      list: (project) => run(instances.list(project)),
      status: (project, id) => run(instances.status(project, id)),
      start: (project, id) => run(instances.start(project, id)),
      stop: (project, id) => run(instances.stop(project, id)),
      read: (project) => run(rooms.read(project)),
      apply: (project, change, origin) => run(rooms.apply(project, change, origin)),
      stateToken: (project, id, payload) => run(instances.stateToken(project, id, payload)),
      prove: chromeStateProver(artifacts.chrome),
    });

    const analysisTools = new AnalysisTools({
      read: (project) => run(rooms.read(project)),
      apply: (project, change, origin) => run(rooms.apply(project, change, origin)),
      list: (project) => run(instances.list(project)),
      status: (project, id) => run(instances.status(project, id)),
      gitCommonDir: async (project) => (await run(repositories.read(project)))?.gitCommonDir,
      analyse: (worktree, gitCommonDir) => run(analyseWorktree(git, { worktree, gitCommonDir })),
      mockLog: (project, id) => run(instances.mockLog(project, id)),
      recordStart: (project, id, settings) => run(instances.recordStart(project, id, settings)),
      recordStop: (project, id, save) => run(instances.recordStop(project, id, save)),
      shareSetupFiles: (project, from, files) => run(instances.shareSetupFiles(project, from, files)),
      projectFolder: (project) => run(projects.folder(projectSlug(project))),
      patch: (project, id) => run(Effect.flatMap(instanceTarget(project, id), (at) => instancePatch(git, at))),
      stateToken: (project, id, payload) => run(instances.stateToken(project, id, payload)),
      instances: instanceTools,
      freeze: chromeFreezer(artifacts.chrome),
      proveRestore: chromeRestoreProver(artifacts.chrome),
    });

    const preview = new PreviewTools({
      read: (project) => run(rooms.read(project)),
      ...(repositoriesOn ? { screen: (project: string, instance: string) => run(instances.start(project, instance)).then(() => run(instances.status(project, instance))), instance: (project: string, instance: string) => run(instances.status(project, instance)) } : {}),
      chrome: artifacts.chrome,
      findChrome: artifacts.findChrome,
      previewPort: () => previewPort,
      registerCloser: (project, close) => void run(openProjects.register(project, "preview tabs", Effect.promise(close))),
    }, config.features);

    const selection = yield* SelectionHub;
    const runs = yield* Runs;
    const nodeRuns = yield* NodeRuns;
    const catalogue = yield* Catalogue;
    const videoCatalogue = yield* VideoCatalogue;
    const renderJobs = yield* RenderJobs;
    const media = yield* MediaStore;
    const catalogues = providerCatalogues({
      vercelOrigin: config.vercelOrigin,
      openRouter: (medium) => run(medium === "image" ? catalogue.listImageModels : catalogue.listTextModels),
    });
    const runtime = new AgentRuntime({
      dataDir: config.dataDir,
      selection,
      generationRuns: {
        nodes: { plan: (input) => run(nodeRuns.plan(input)), run: (input) => run(nodeRuns.run(input)) },
        runImage: (request) => run(runs.image(request)),
        runText: (request) => run(runs.text(request)),
        pricing: (model) => run(catalogue.imagePricing(model)),
        models: (kind, provider) =>
          (kind === "video" ? run(videoCatalogue.list) : run(settings.read).then((current) => catalogues[provider](current, "image"))).then((answer) => answer.models),
        defaultModel: (kind, provider) =>
          run(settings.read).then((current) => (kind === "video" ? current.videoModel : GENERATION_PROVIDERS[provider].defaultModel(current, "image"))),
        providerKeys: () => run(settings.read).then(providerKeysOf),
        startVideo: (request) => run(renderJobs.start(request)),
        onVideoFinished: (jobId, handler) => renderJobs.onFinished(jobId, handler),
        track: (project, handler) => {
          const fiber = Effect.runForkWith(context)(Stream.runForEach(runs.subscribe(project), (event) => Effect.sync(() => handler(event))));
          return () => void Effect.runPromiseWith(context)(Fiber.interrupt(fiber)).catch(() => undefined);
        },
        book: connections.book,
      },
      testAgentScript: config.testAgentScript,
      features: config.features,
      idleMs: config.testAgentIdleMs,
      outsideTurnIdleMs: config.outsideTurnIdleMs,
      uploadUrlTtlMs: config.testUploadUrlTtlMs,
      agentDebug: config.agentDebug,
      projectFolder: async (project) => {
        const slug = projectSlug(project);
        return slug === "" ? undefined : join(await run(settings.outputDir), slug);
      },
      openDatabase: async (slug) => (await run(database.open(slug))).db,
      registerCloser: (slug, name, close) => run(openProjects.register(slug, name, Effect.promise(close))),
      rooms: {
        read: (project) => run(rooms.read(project)),
        apply: (project, change, origin) => run(rooms.apply(project, change, origin)),
        clock: (project) => run(rooms.clock(project)),
        changeLog: (project, clock) => run(rooms.changeLog(project, clock)),
      },
      runEnvironment: (provider) => run(detection.runEnvironment(provider)),
      defaultModel: async (provider) => defaultModel((await run(detection.statuses({})))[provider].models ?? []),
      saveMedia: (project, input) => media.save(project, input),
      providerCommands: async (provider) => (await run(detection.statuses({})))[provider].commands?.map((command) => command.name),
      realAdapter,
      extraTools: (tools) => [
        ...new ArtifactTools(tools, () => previewPort).tools(),
        ...new ComponentTools(tools, () => previewPort).tools(),
        ...preview.tools(),
        ...(repositoriesOn ? instanceTools.tools() : []),
        ...(repositoriesOn ? analysisTools.tools() : []),
      ],
      repository: async (project) => {
        const repository = await run(repositories.read(project));
        if (repository === undefined) return undefined;
        return {
          root: repository.root,
          setupFiles: repository.setup?.files ?? [],
          worktrees: join(config.dataDir, "worktrees", project),
          setupChat: repository.setupChat,
          worktreeOf: async (id) => {
            if (!repositoriesOn) return undefined;
            const instance = await run(instances.status(project, id)).catch(() => undefined);
            return instance === undefined || instance.state === "removed" ? undefined : instance.worktree;
          },
          checkpoint: (id, chatId, turn) => run(Effect.flatMap(checkpointAt(project, id), (at) => captureCheckpoint(git, at, checkpointRef(id, chatId, turn)))),
          checkpointChanges: (id, chatId, turn) =>
            run(
              Effect.gen(function* () {
                const at = yield* checkpointAt(project, id);
                const ref = checkpointRef(id, chatId, turn);
                const { files } = yield* changesSince(git, at, ref);
                if (files.length === 0) yield* dropCheckpoint(git, at, ref);
                return files;
              }),
            ),
          sweepCheckpoints: (keep) =>
            repositoriesOn
              ? run(
                  Effect.gen(function* () {
                    const slug = projectSlug(project);
                    const live = new Set((yield* instances.list(slug)).filter((instance) => instance.state !== "removed").map((instance) => checkpointStorePath(config.dataDir, slug, instance.id)));
                    const folder = join(config.dataDir, "checkpoints", slug);
                    yield* Effect.promise(() => sweepUnfinishedStores(folder));
                    const stores = yield* Effect.promise(() => readdir(folder).catch(() => [] as string[]));
                    for (const name of stores.filter((entry) => entry.endsWith(".git"))) {
                      const store = checkpointStorePath(config.dataDir, slug, name.slice(0, -".git".length));
                      yield* live.has(store) ? sweepCheckpointStore(git, store, keep) : removeCheckpointStore(store);
                    }
                    yield* dropLegacyCheckpoints(git, repository.root);
                  }),
                )
              : Promise.resolve(),
        };
      },
      onSessionClosed: (_project, chatId) => void preview.closeChat(chatId),
      providerReady: async (provider) => (await run(detection.statuses({})))[provider].status === "ready",
    });
    yield* rooms.afterCommit((project, change) => runtime.commentCommitted(project, change));

    const setupTools = new SetupTools({
      read: (project) => run(rooms.read(project)),
      setupScreen: (project, chatId) => runtime.setupScreen(project, chatId),
      select: (project, shapeIds) => selection.apply(projectSlug(project), shapeIds),
      activity: (project, chatId, activity) => runtime.appendActivity(project, chatId, activity),
      turnId: (project, chatId) => runtime.turnIdOf(project, chatId),
      start: (project, id) => run(instances.start(project, id)),
      status: (project, id) => run(instances.status(project, id)),
      render: () => artifacts.screenRenderer,
      saveSetup: (project, setup, from) => run(instances.saveSetup(project, setup, from)),
      saved: async (project) => (await run(repositories.read(projectSlug(project))))?.setup ?? null,
    });
    if (repositoriesOn) for (const tool of setupTools.tools()) runtime.registry.register(tool);

    const setupProvider = async (): Promise<AgentProvider | undefined> => {
      if (config.testAgentScript !== undefined) return "claude";
      const statuses = await run(detection.statuses({}));
      return (["claude", "codex"] as const).find((provider) => statuses[provider].status === "ready");
    };

    const now = () => new Date().toISOString();

    const setupLocks = new Map<string, Promise<unknown>>();

    const oneAtATime = <A>(slug: string, work: () => Promise<A>): Promise<A> => {
      const next = (setupLocks.get(slug) ?? Promise.resolve()).then(work);
      setupLocks.set(
        slug,
        next.catch(() => undefined),
      );
      return next;
    };

    const runningSetup = async (slug: string, chatId: string | null): Promise<string | undefined> => {
      if (chatId === null) return undefined;
      const chat = await runtime.chat(slug, chatId);
      return chat?.latestTurn?.state === "running" ? chatId : undefined;
    };

    const openSetup = (project: string, warning?: string) =>
      Effect.tryPromise({
        try: () =>
          oneAtATime(projectSlug(project), async (): Promise<string | null> => {
            const slug = projectSlug(project);
            const repository = await run(repositories.read(slug));
            if (repository === undefined) throw unframedError("bad_request", NOT_A_REPOSITORY_PROJECT);
            const text = warning === undefined ? SETUP_FIRST_MESSAGE : fixSetupWarningInstruction(warning);
            const running = await runningSetup(slug, repository.setupChat);
            if (running !== undefined) {
              await runtime.dispatch({ type: "thread.turn.start", commandId: randomUUID(), projectId: slug, threadId: running, message: { messageId: `setup:${randomUUID()}`, text, attachments: [] }, steer: true, createdAt: now() });
              if (warning === undefined) await run(repositories.update(slug, (stored) => ({ ...stored, status: "setting-up" })));
              activity("setup.open", { project: slug, mode: warning === undefined ? "full" : "warning", opened: true, chat: running, joined: true });
              return running;
            }
            const provider = await setupProvider();
            if (provider === undefined) {
              activity("setup.open", { project: slug, mode: warning === undefined ? "full" : "warning", opened: false, reason: "no agent is ready" });
              return null;
            }
            const live = new Set((await run(instances.list(slug))).filter((instance) => instance.state !== "removed").map((instance) => instance.id));
            const screen = (await run(rooms.read(slug))).find((record) => isScreenShape(record) && live.has(record.props.instance));
            const chatId = randomUUID();
            const selected = screen === undefined ? [] : [screen.id as string];
            await runtime.dispatch({ type: "thread.create", commandId: randomUUID(), projectId: slug, threadId: chatId, modelSelection: { provider, model: "", traits: {} }, tags: selected, createdAt: now() });
            await runtime.dispatch({ type: "thread.meta.update", commandId: randomUUID(), projectId: slug, threadId: chatId, title: "Setup" });
            activity("setup.open", { project: slug, mode: warning === undefined ? "full" : "warning", opened: true, chat: chatId, provider, ...(screen === undefined ? {} : { shape: screen.id }) });
            await run(repositories.update(slug, (stored) => ({ ...stored, status: warning === undefined ? "setting-up" : stored.setup === null ? stored.status : "ready", setupChat: chatId })));
            await runtime.dispatch({
              type: "thread.turn.start",
              commandId: randomUUID(),
              projectId: slug,
              threadId: chatId,
              message: { messageId: `setup:${randomUUID()}`, text, attachments: [], ...(selected.length === 0 ? {} : { context: { selection: selected } }) },
              createdAt: now(),
            });
            return chatId;
          }),
        catch: toUnframed,
      });

    const setupVerdict = (project: string, accepted: boolean, note: string | undefined) =>
      Effect.tryPromise({
        try: async (): Promise<Repository> => {
          const slug = projectSlug(project);
          const repository = await run(repositories.read(slug));
          if (repository === undefined) throw unframedError("bad_request", NOT_A_REPOSITORY_PROJECT);
          const chatId = repository.setupChat;
          if (chatId === null) throw unframedError("conflict", NO_SETUP_OPEN);
          activity("setup.verdict", { project: slug, chat: chatId, accepted });
          if (accepted) {
            const saved = await run(repositories.update(slug, (stored) => ({ ...stored, status: "ready", setupChat: null })));
            await runtime.dispatch({ type: "thread.session.stop", commandId: randomUUID(), projectId: slug, threadId: chatId }).catch(() => undefined);
            const note = await analysisTools.placeAfterSetup(slug).catch((error: unknown) => logInfo(`no Screens placed for routes: ${errorText(error)}`));
            if (typeof note === "string")
              runtime.appendActivity(slug, chatId, { id: `${SETUP_PLACED}:${randomUUID()}`, tone: "info", kind: SETUP_PLACED, summary: note, payload: {}, turnId: runtime.turnIdOf(slug, chatId), createdAt: now() });
            return saved;
          }
          const text = note?.trim() ?? "";
          if (text === "") throw unframedError("bad_request", REJECTION_NEEDS_NOTE);
          await runtime.dispatch({
            type: "thread.turn.start",
            commandId: randomUUID(),
            projectId: slug,
            threadId: chatId,
            message: { messageId: `setup:${randomUUID()}`, text: setupRejection(text), attachments: [] },
            createdAt: now(),
          });
          return repository;
        },
        catch: toUnframed,
      });

    const opened = (projectId: string) =>
      Effect.tryPromise({ try: () => runtime.project(projectId), catch: toUnframed });

    const subscribe = <A>(
      projectId: string,
      exists: (agent: Awaited<ReturnType<AgentRuntime["project"]>>) => boolean,
      open: (agent: Awaited<ReturnType<AgentRuntime["project"]>>, emit: (item: A) => void) => (() => void) | undefined,
    ) =>
      Stream.unwrap(
        Effect.gen(function* () {
          const agent = yield* opened(projectId);
          if (!exists(agent)) return yield* unframedError("not_found", "That chat does not exist.");
          return Stream.callback<A, UnframedError>((queue) =>
            Effect.gen(function* () {
              let stop: (() => void) | undefined;
              const end = () => {
                stop?.();
                agent.subscriptions.delete(end);
                Queue.endUnsafe(queue);
              };
              stop = open(agent, (item) => Queue.offerUnsafe(queue, item));
              if (stop === undefined) {
                Queue.endUnsafe(queue);
                return;
              }
              agent.subscriptions.add(end);
              yield* Effect.addFinalizer(() =>
                Effect.sync(() => {
                  stop?.();
                  agent.subscriptions.delete(end);
                }),
              );
            }),
          );
        }),
      );

    const attachmentRoutes = [runtime.attachments.route(), runtime.attachments.serveRoute()];
    return Agents.of({
      runtime,
      dispatch: (command) => {
        const decided: ClientCommand = command;
        return Effect.tryPromise({ try: () => runtime.dispatch(decided), catch: toUnframed });
      },
      subscribeShell: (projectId, afterSequence) =>
        subscribe<ShellStreamItem>(projectId, () => true, (agent, emit) => openShell(agent.engine, afterSequence, emit)),
      subscribeThread: (projectId, threadId, afterSequence) =>
        subscribe<ThreadStreamItem>(
          projectId,
          (agent) => agent.engine.chat(threadId)?.deletedAt === null,
          (agent, emit) => openThread(agent.engine, threadId, afterSequence, emit),
        ),
      searchThreads: (projectId, query, limit) =>
        Effect.tryPromise({ try: async () => ({ matches: await runtime.searchThreads(projectId, query, limit) }), catch: toUnframed }),
      turnDiff: (input) =>
        Effect.tryPromise({
          try: () => runtime.turnDiff(input.projectId, input.threadId, input.fromTurnCount, input.toTurnCount, input.ignoreWhitespace === true),
          catch: toUnframed,
        }),
      createUploadUrl: (input) =>
        Effect.try({
          try: () => runtime.attachments.createUploadUrl(input),
          catch: (error) => (error instanceof AttachmentRefused ? unframedError("bad_request", error.message) : toUnframed(error)),
        }),
      routes: [
        mcpRoute(runtime.tokens, runtime.registry, undefined, {
          book: connections.book,
          listProjects: () => outsideProjects(),
          tools: () => [
            ...runtime.registry.list().filter((tool) => tool.scope === undefined || (tool.scope === "repository" && OUTSIDE_ANALYSIS_TOOLS.has(tool.name))),
            ...runtime.outsideTools,
          ],
          projectSlug: async (name) => {
            const slug = projectSlug(name);
            const names = await projects.list.pipe(Effect.runPromise);
            return names.includes(slug) ? slug : undefined;
          },
          call: async (call) => {
            if (WHITEBOARD_ONLY_TOOLS.has(call.tool.name) && (await run(repositories.kinds([call.slug])))[call.slug] === "repository") return refusal(noPagesInRepository(call.slug));
            if (call.tool.scope === "repository" && (await run(repositories.kinds([call.slug])))[call.slug] !== "repository") return refusal(NOT_A_REPOSITORY_PROJECT);
            return runtime.outside.call(call);
          },
          endSession: (sessionId) => runtime.endOutsideSession(sessionId),
        }),
        ...attachmentRoutes,
      ],
      attachmentRoutes,
      openSetup,
      confirmLogin: (project) => Effect.sync(() => setupTools.confirmLogin(project)),
      setupVerdict,
      showStates: (project, shape) => Effect.tryPromise({ try: () => analysisTools.showStates(projectSlug(project), shape), catch: (error) => (error instanceof UnframedError ? error : unframedError("bad_request", errorText(error))) }),
      writeText: (input) =>
        Effect.promise(async () => {
          const provider = await setupProvider();
          if (provider === undefined) return undefined;
          return runtime.writeText(provider, input).catch((error: unknown) => {
            logInfo(`no generated text: ${errorText(error)}`);
            return undefined;
          });
        }),
    });
  }),
);
