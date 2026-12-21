import { homedir } from "node:os";
import { UnframedError, UnframedRpcs, unframedError, type ResultRecipe } from "@unframed/contracts";
import { checkSavedState, connectionSetup, NOT_A_SCREEN_OF_INSTANCE, RECORDED_MOCK_FILE, recordOrigins } from "@unframed/domain";
import { AgentConnections } from "../agentConnections/layer.ts";
import { SelectionHub } from "../selection/liveSelection.ts";
import { applyParametersInstruction, artifactTitle, projectSlug } from "@unframed/domain";
import type { SelectionApply } from "@unframed/contracts";
import * as Queue from "effect/Queue";
import * as Stream from "effect/Stream";
import { errorText } from "../log.ts";
import { recordActivity } from "../activity.ts";
import { exportKit, kitUsage } from "../kits/kitFiles.ts";
import { kitOf } from "../kits/tokensFile.ts";
import type { TLRecord } from "@tldraw/tlschema";
import * as Effect from "effect/Effect";
import { CanvasRooms } from "../canvas/rooms.ts";
import { MediaStore } from "../media/mediaStore.ts";
import { clearStoredModels } from "../lastUsed.ts";
import { Native } from "../native.ts";
import { Catalogue } from "../openRouter/catalogue.ts";
import { ElevenLabsError, listAudioModels, listVoices, subscriptionStatus } from "../elevenLabs/client.ts";
import { ACTIVITY_BATCH_MAX, ELEVENLABS_NO_KEY, FEATURE_OFF_MESSAGES, REPOSITORY_FOLDER_PROMPT, featureList, GENERATION_PROVIDERS, providerServesMessage } from "@unframed/domain";
import type { Feature } from "@unframed/contracts";
import { vercelCredits } from "../vercel/client.ts";
import { providerCatalogues } from "../runs/providers.ts";
import { VideoCatalogue } from "../openRouter/videoCatalogue.ts";
import { Runs } from "../runs/runs.ts";
import { RenderJobs } from "../video/renderJobs.ts";
import { PreferencesStore } from "../preferencesStore.ts";
import { Projects } from "../projects.ts";
import { Instances } from "../instances/layer.ts";
import { RpcSockets } from "./sockets.ts";
import { isScreenShape, screenRecord } from "../screens/firstScreen.ts";
import { Repositories } from "../repositories/layer.ts";
import { InstanceGit } from "../instances/instanceGit.ts";
import { updateHomeFolders, writeStartKit } from "../homeProjects.ts";
import { forgetMember, renameMember } from "@unframed/domain";
import { filePath, revealFiles } from "../reveal.ts";
import { Config } from "../services.ts";
import { SettingsStore } from "../settingsStore.ts";
import { guardHandlers } from "./guardHandlers.ts";
import { copyPresetFiles } from "../library/presetCopier.ts";
import { PresetStore } from "../library/presetStore.ts";
import { ProviderDetection } from "../agent/detection.ts";
import { Agents } from "../agent/layer.ts";
import { Lifecycle } from "../lifecycle.ts";
import { OAuth } from "../oauth/oauth.ts";
import { Artifacts } from "../artifacts/layer.ts";
import { legacyImportMethods } from "../legacy/methods.ts";
import { ProjectDatabase } from "../projectDatabase.ts";
import { projectActivityStream } from "../projectActivity.ts";
import { IpadAccess } from "../ipad/layer.ts";
import { NativeAccess } from "../nativeApp/layer.ts";
import { commitListeners, nativeItemsStream } from "../nativeApp/items.ts";
import { CLIENT_HEADER, DEVICE_ID_HEADER } from "../ipad/deviceSockets.ts";

const clientOf = (headers: Readonly<Record<string, string>>): "mac" | "device" => (headers[CLIENT_HEADER] === "device" ? "device" : "mac");
import { NodeRuns } from "../nodes/nodeRuns.ts";
import { flowContent } from "../nodes/flowSave.ts";

const asUnframed = (error: unknown): UnframedError => (error instanceof UnframedError ? error : unframedError("internal", errorText(error)));

const SCREEN_WAIT_MS = 3000;
const SCREEN_WAIT_STEP_MS = 100;

const isScreenOfInstance = (record: TLRecord | undefined, instance: string): boolean => isScreenShape(record) && record.props.instance === instance;

export const rpcHandlersLayer = UnframedRpcs.toLayer(
  Effect.gen(function* () {
    const settings = yield* SettingsStore;
    const projects = yield* Projects;
    const repositories = yield* Repositories;
    const instanceGit = yield* InstanceGit;
    const instances = yield* Instances;
    const sockets = yield* RpcSockets;
    sockets.onDisconnect((clientId) => Effect.runFork(instances.release(String(clientId))));
    const native = yield* Native;
    const preferences = yield* PreferencesStore;
    const rooms = yield* CanvasRooms;
    const media = yield* MediaStore;
    const config = yield* Config;
    const catalogue = yield* Catalogue;
    const catalogues = providerCatalogues({
      vercelOrigin: config.vercelOrigin,
      openRouter: (medium) => Effect.runPromise(medium === "image" ? catalogue.listImageModels : catalogue.listTextModels),
    });
    const videoCatalogue = yield* VideoCatalogue;
    const runs = yield* Runs;
    const renderJobs = yield* RenderJobs;
    const presets = yield* PresetStore;
    const detection = yield* ProviderDetection;
    const agents = yield* Agents;
    const lifecycle = yield* Lifecycle;
    const oauth = yield* OAuth;
    const artifacts = yield* Artifacts;
    const connections = yield* AgentConnections;
    const selectionHub = yield* SelectionHub;
    const ipad = yield* IpadAccess;
    const nativeAccess = yield* NativeAccess;
    const commits = commitListeners();
    yield* rooms.afterCommit((project) => commits.emit(project));
    const signedFor = (deviceId: string | undefined) => (path: string) => {
      if (deviceId === undefined) return path;
      const token = nativeAccess.signPath(deviceId, path);
      return token === undefined ? path : `${path}?t=${encodeURIComponent(token)}`;
    };
    const nodeRuns = yield* NodeRuns;
    const legacy = legacyImportMethods(yield* ProjectDatabase, projects);
    const context = yield* Effect.context<SettingsStore | Projects | Native>();

    const testOnly = <A, E>(run: () => Effect.Effect<A, E>) =>
      config.testCanvasRpc ? run() : Effect.fail(unframedError("unavailable", "That method is only for tests."));

    const featureOn = <A, E>(feature: Feature, run: () => Effect.Effect<A, E>) =>
      config.features.has(feature) ? run() : Effect.fail(unframedError("unavailable", FEATURE_OFF_MESSAGES[feature]));

    const screenOfInstance = (project: string, instance: string, shape: string) =>
      Effect.gen(function* () {
        for (let waited = 0; ; waited += SCREEN_WAIT_STEP_MS) {
          const record = yield* rooms.record(project, shape);
          if (isScreenOfInstance(record, instance)) return;
          if (record !== undefined || waited >= SCREEN_WAIT_MS) return yield* unframedError("bad_request", NOT_A_SCREEN_OF_INSTANCE);
          yield* Effect.sleep(SCREEN_WAIT_STEP_MS);
        }
      });

    return guardHandlers({
      "server.health": (_payload, { headers }) =>
        Effect.flatMap(nativeAccess.hello, (hello) =>
          Effect.map(settings.view, (view) => ({
            ...view,
            ok: true as const,
            client: clientOf(headers),
            features: featureList(config.features),
            apiLevel: hello.apiLevel,
            machine: hello.machine,
            kind: hello.kind,
            desktop: !config.noDesktop,
          })),
        ),
      "native.status": () => featureOn("native-app", () => nativeAccess.status),
      "native.pairStart": () => featureOn("native-app", () => nativeAccess.pairStart),
      "native.devices": () => featureOn("native-app", () => Effect.map(nativeAccess.devices, (devices) => ({ devices }))),
      "native.revoke": ({ id }) => featureOn("native-app", () => Effect.as(nativeAccess.revoke(id), {})),
      "native.items": ({ project }, { headers }) => {
        if (!config.features.has("native-app")) return Stream.fail(unframedError("unavailable", FEATURE_OFF_MESSAGES["native-app"]));
        const deviceId = headers[DEVICE_ID_HEADER];
        const sign = signedFor(deviceId);
        return nativeItemsStream(
          {
            read: (name) => rooms.read(name) as Effect.Effect<ReadonlyArray<never>, UnframedError>,
            changeLog: (name, clock) => rooms.changeLog(name, clock),
            shell: (name) => agents.subscribeShell(name, undefined),
            onCommit: commits.add,
            fileUrl: (name, file) => sign(`/api/file/${encodeURIComponent(name)}/${encodeURIComponent(file)}`),
            previewUrl: (name, file) => (deviceId === undefined ? null : nativeAccess.previewUrl(deviceId, name, file)),
            snapshots: (name) => artifacts.snapshots(name),
            ...(deviceId === undefined ? {} : { refreshMs: Math.max(1000, Math.floor(config.signedUrlTtlMs / 2)) }),
          },
          project,
        );
      },
      "native.previewBase": ({ project }, { headers }) =>
        featureOn("native-app", () => {
          const deviceId = headers[DEVICE_ID_HEADER];
          return Effect.succeed({ base: deviceId === undefined ? null : (nativeAccess.previewBase(deviceId, project) ?? ipad.previewBase(deviceId, project)) });
        }),
      "native.setDials": ({ project, shapeId, values }) =>
        featureOn("native-app", () =>
          Effect.flatMap(rooms.read(project), (records) => {
            const record = records.find((candidate) => candidate.id === shapeId);
            if (record === undefined || record.typeName !== "shape" || (record.type !== "page" && record.type !== "motion")) {
              return Effect.fail(unframedError("not_found", "That page or motion is not on the board any more."));
            }
            const next = { ...record, props: { ...(record.props as unknown as Record<string, unknown>), dials: values } } as unknown as TLRecord;
            return Effect.as(rooms.apply(project, { put: [next], remove: [] }, { kind: "server", id: "native-dials" }), {});
          }),
        ),
      "native.applyDialsText": ({ project, shapeId, name }) =>
        featureOn("native-app", () =>
          Effect.flatMap(rooms.read(project), (records) => {
            const record = records.find((candidate) => candidate.id === shapeId);
            if (record === undefined || record.typeName !== "shape" || (record.type !== "page" && record.type !== "motion")) {
              return Effect.fail(unframedError("not_found", "That page or motion is not on the board any more."));
            }
            const props = record.props as unknown as Record<string, unknown>;
            const dials = typeof props.dials === "object" && props.dials !== null ? (props.dials as Record<string, unknown>) : {};
            return Effect.succeed({ text: applyParametersInstruction({ name: name || "Parameters", kind: record.type, title: artifactTitle(props), values: dials }) });
          }),
        ),
      "ipad.status": () => ipad.status,
      "ipad.setAvailability": ({ available }) => Effect.as(ipad.setAvailability(available), {}),
      "ipad.pairStart": () => ipad.pairStart,
      "ipad.devices": () => Effect.map(ipad.devices, (devices) => ({ devices })),
      "ipad.revoke": ({ id }) => Effect.as(ipad.revoke(id), {}),
      "ipad.exportProfile": () => Effect.flatMap(ipad.exportProfile, (path) => Effect.as(native.reveal(config.ipadDir, [path]), { path })),
      "settings.get": () => settings.view,
      "settings.update": (patch) =>
        Effect.tap(Effect.tap(Effect.tap(lifecycle.updateSettings(patch), () => ipad.apply), () => nativeAccess.apply), () =>
          Effect.andThen(clearStoredModels(preferences, patch), () =>
            Effect.all([
              patch.claudePath !== undefined || patch.claudeConfigDir !== undefined ? detection.forget("claude") : Effect.void,
              patch.codexPath !== undefined ? detection.forget("codex") : Effect.void,
            ]),
          ),
        ),
      "settings.subscribe": () => settings.subscribe,
      "settings.removeKey": () => lifecycle.removeKey,
      "settings.removeElevenLabsKey": () => lifecycle.removeElevenLabsKey,
      "elevenlabs.status": () =>
        Effect.flatMap(settings.read, (current) =>
          Effect.tryPromise({
            try: () => subscriptionStatus(config.elevenLabsOrigin, current.elevenLabsKey),
            catch: (error) => unframedError("upstream", errorText(error)),
          }),
        ),
      "settings.removeVercelKey": () => lifecycle.removeVercelKey,
      "vercel.status": () =>
        Effect.flatMap(settings.read, (current) =>
          Effect.tryPromise({
            try: () => vercelCredits(config.vercelOrigin, current.vercelKey),
            catch: (error) => unframedError("upstream", errorText(error)),
          }),
        ),
      "voices.list": (input) =>
        Effect.flatMap(settings.read, (current) =>
          current.elevenLabsKey === ""
            ? Effect.fail(unframedError("unavailable", ELEVENLABS_NO_KEY))
            : Effect.tryPromise({
                try: () => listVoices(config.elevenLabsOrigin, current.elevenLabsKey, input),
                catch: (error) => unframedError("upstream", error instanceof ElevenLabsError ? error.message : errorText(error)),
              }),
        ),
      "run.audio": (request) => runs.audio(request),
      "oauth.start": () => oauth.start,
      "oauth.pending": () => oauth.pending,
      "oauth.cancel": () => lifecycle.cancelConnection,
      "oauth.status": () => oauth.status,
      "projects.rename": ({ name, to }) =>
        Effect.tap(lifecycle.renameProject(name, to), (renamed) => updateHomeFolders(preferences, (state) => renameMember(state, projectSlug(name), renamed.name))),
      "projects.delete": ({ name, confirmRenders }) =>
        Effect.tap(lifecycle.deleteProject(name, confirmRenders === true), () => updateHomeFolders(preferences, (state) => forgetMember(state, projectSlug(name)))),
      "settings.pickFolder": () =>
        Effect.map(Effect.flatMap(settings.outputDir, native.pickFolder), (path) => ({ path })),
      "projects.list": () => Effect.flatMap(projects.list, (list) => Effect.map(repositories.kinds(list), (kinds) => ({ projects: [...list], kinds }))),
      "repositories.pickFolder": () => featureOn("repositories", () => Effect.map(native.pickFolder(homedir(), REPOSITORY_FOLDER_PROMPT), (path) => ({ path }))),
      "repositories.add": ({ path, name }) =>
        featureOn("repositories", () =>
          Effect.gen(function* () {
            const { placed, ...added } = yield* repositories.add(path, name);
            if (placed) {
              const records = yield* rooms.read(added.name);
              yield* rooms.apply(added.name, { put: [screenRecord(records, added.instance, { x: 0, y: 0 })], remove: [] }, { kind: "server", id: "repositories.add" });
            }
            if (!added.existing) yield* Effect.ignore(agents.openSetup(added.name));
            return { ...added, repository: (yield* repositories.read(added.name)) ?? added.repository };
          }),
        ),
      "screens.stateToken": ({ project, instance, steps, mocks, seed }) =>
        featureOn("repositories", () => {
          const checked = checkSavedState({ steps, mocks, seed });
          if ("error" in checked) return Effect.fail(unframedError("bad_request", checked.error, { reason: "broken-state" }));
          return checked.state === undefined ? Effect.succeed({ token: null as string | null }) : Effect.map(instances.stateToken(project, instance, checked.state), (token): { token: string | null } => ({ token }));
        }),
      "instances.screenPort": ({ project, instance, shape, holdsState }) =>
        featureOn("repositories", () =>
          Effect.gen(function* () {
            yield* screenOfInstance(project, instance, shape);
            const port = yield* instances.screenPort(project, instance, shape, holdsState);
            if (isScreenOfInstance(yield* rooms.record(project, shape), instance)) return { port };
            yield* instances.releaseScreen(project, instance, shape);
            return yield* unframedError("bad_request", NOT_A_SCREEN_OF_INSTANCE);
          }),
        ),
      "repositories.setup": ({ project, warning }) => featureOn("repositories", () => Effect.map(agents.openSetup(project, warning), (chatId) => ({ chatId }))),
      "repositories.dismissWarning": ({ project, warning }) => featureOn("repositories", () => Effect.map(repositories.dismissWarning(project, warning), (repository) => ({ repository }))),
      "repositories.confirmLogin": ({ project }) => featureOn("repositories", () => Effect.map(agents.confirmLogin(project), (waiting) => ({ waiting }))),
      "repositories.setupVerdict": ({ project, accepted, note }) => featureOn("repositories", () => Effect.map(agents.setupVerdict(project, accepted, note), (repository) => ({ repository }))),
      "repositories.locate": ({ project, path }) => featureOn("repositories", () => Effect.map(repositories.locate(project, path), (repository) => ({ repository }))),
      "repositories.read": ({ project }) => featureOn("repositories", () => Effect.map(repositories.read(project), (repository) => ({ repository: repository ?? null }))),
      "instances.branches": ({ project }) => featureOn("repositories", () => instances.branches(project)),
      "instances.diff": ({ project, id }) => featureOn("repositories", () => instanceGit.diff(project, id)),
      "instances.patch": ({ project, id }) => featureOn("repositories", () => instanceGit.patch(project, id)),
      "instances.checkpointChanges": ({ project, id, chat, turn }) => featureOn("repositories", () => instanceGit.checkpointChanges(project, id, chat, turn)),
      "instances.rollBack": ({ project, id, chat, turn }) => featureOn("repositories", () => instanceGit.rollBack(project, id, chat, turn)),
      "instances.recordStart": ({ project, id, origins }) =>
        featureOn("repositories", () => {
          const named = recordOrigins(origins);
          return "error" in named ? Effect.fail(unframedError("bad_request", named.error)) : instances.recordStart(project, id, { origins: named, file: RECORDED_MOCK_FILE });
        }),
      "instances.recordStop": ({ project, id, save }) => featureOn("repositories", () => instances.recordStop(project, id, save)),
      "screens.showStates": ({ project, shape }) => featureOn("repositories", () => agents.showStates(project, shape)),
      "instances.gitAction": ({ project, id, action }) => featureOn("repositories", () => instanceGit.act(project, id, action)),
      "screens.capture": ({ project, shape, w, h, html, parts, lost }) => featureOn("repositories", () => artifacts.screenCapture(project, shape, { w, h, html, parts, lost })),
      "screens.pictureLost": ({ project, key }) => featureOn("repositories", () => artifacts.pictureLost(project, key)),
      "screens.pictureLostChanges": ({ project }) =>
        config.features.has("repositories") ? artifacts.pictureLostChanges(project) : Stream.fail(unframedError("unavailable", FEATURE_OFF_MESSAGES.repositories)),
      "instances.create": ({ project, base, branch }) =>
        featureOn("repositories", () => instances.create(project, { ...(base === undefined ? {} : { base }), ...(branch === undefined ? {} : { branch }) })),
      "instances.remove": ({ project, id, force, deleteBranch }) =>
        featureOn("repositories", () =>
          instances.remove(project, id, { ...(force === undefined ? {} : { force }), ...(deleteBranch === undefined ? {} : { deleteBranch }) }),
        ),
      "instances.list": ({ project }) => featureOn("repositories", () => Effect.map(instances.list(project), (list) => ({ instances: [...list] }))),
      "instances.status": ({ project, id }) => featureOn("repositories", () => instances.status(project, id)),
      "instances.start": ({ project, id }) => featureOn("repositories", () => instances.start(project, id)),
      "instances.stop": ({ project, id }) => featureOn("repositories", () => instances.stop(project, id)),
      "instances.demand": ({ project, client, ids }, { client: connection }) =>
        featureOn("repositories", () => Effect.map(instances.demand(project, client, ids, String(connection.id)), (list) => ({ instances: [...list] }))),
      "instances.prestart": ({ project, id }) => featureOn("repositories", () => instances.prestart(project, id)),
      "instances.subscribe": ({ project }) =>
        config.features.has("repositories") ? instances.changes(project) : Stream.fail(unframedError("unavailable", FEATURE_OFF_MESSAGES.repositories)),
      "projects.activity": () =>
        projectActivityStream({
          list: projects.list,
          live: (project) =>
            Effect.map(runs.liveRuns(project), (liveRuns) => {
              const chats = agents.runtime.liveActivity(project);
              return { running: liveRuns + chats.running, needsYou: chats.needsYou };
            }),
        }).pipe(Stream.mapError(asUnframed)),
      "projects.create": ({ name, kit }) =>
        Effect.gen(function* () {
          const slug = yield* projects.create(name);
          if (kit !== undefined) yield* writeStartKit(rooms, slug, kit);
          return { name: slug };
        }),
      "files.reveal": (input) => revealFiles(input).pipe(Effect.provideContext(context)),
      "files.path": (input) => filePath(input).pipe(Effect.provideContext(context)),
      "files.copy": (input) => Effect.map(media.copy(input.project, input.file, input.from), (file) => ({ file })),
      "activity.record": ({ window, events }) =>
        featureOn("activity-log", () =>
          Effect.sync(() => {
            for (const event of events.slice(0, ACTIVITY_BATCH_MAX)) {
              const parsed = Date.parse(event.at);
              const at = new Date(Number.isNaN(parsed) ? Date.now() : parsed).toISOString();
              recordActivity("web", event.kind.slice(0, 80), { ...(event.project === undefined ? {} : { project: event.project }), window, ...event.fields }, at);
            }
            return {};
          }),
        ),
      "selection.report": ({ project, windowId, shapeIds }) =>
        Effect.as(
          Effect.sync(() => selectionHub.report(projectSlug(project), windowId, shapeIds)),
          {},
        ),
      "selection.snapshotResult": (result) => Effect.as(Effect.sync(() => selectionHub.snapshotResult(result)), {}),
      "selection.subscribe": ({ project, windowId }) =>
        Stream.callback<SelectionApply, UnframedError>((queue) =>
          Effect.gen(function* () {
            const detach = selectionHub.attach(projectSlug(project), windowId, (item) => Queue.offerUnsafe(queue, item));
            yield* Effect.addFinalizer(() => Effect.sync(detach));
          }),
        ),
      "agentConnections.list": () => Effect.sync(() => ({ connections: connections.book.list() })),
      "agentConnections.create": ({ name, client, spendLimit }) =>
        Effect.tryPromise({ try: () => connections.book.create({ name, client, ...(spendLimit === undefined ? {} : { spendLimit }) }), catch: asUnframed }).pipe(
          Effect.map(({ connection, token }) => ({
            connection,
            token,
            setup: connectionSetup({
              client,
              platform: process.platform,
              execPath: process.execPath,
              shimPath: config.shimPath,
              dataDir: config.dataDir,
              token,
              runAsNode: config.runAsNode,
            }).steps,
          })),
        ),
      "agentConnections.setSpendLimit": ({ id, spendLimit }) =>
        Effect.tryPromise({ try: () => connections.book.setSpendLimit(id, spendLimit), catch: asUnframed }).pipe(Effect.as({})),
      "agentConnections.revoke": ({ id }) =>
        Effect.tryPromise({
          try: async () => {
            await connections.book.revoke(id);
            await agents.runtime.disconnectOutside(id);
          },
          catch: asUnframed,
        }).pipe(Effect.as({})),
      "preferences.get": ({ keys }) => Effect.map(preferences.get(keys), (values) => ({ values })),
      "preferences.set": ({ key, value }) => Effect.as(preferences.set(key, value), {}),
      "preferences.subscribe": ({ keys }) => preferences.subscribe(keys),
      "models.list": ({ medium, provider }) =>
        provider !== undefined && provider !== "openrouter"
          ? GENERATION_PROVIDERS[provider].media.includes(medium) && (medium === "image" || medium === "text")
            ? Effect.flatMap(settings.read, (current) => Effect.promise(() => catalogues[provider](current, medium)))
            : Effect.fail(unframedError("bad_request", providerServesMessage(provider, medium)))
          : medium === "audio"
          ? Effect.flatMap(settings.read, (current) => Effect.promise(() => listAudioModels(config.elevenLabsOrigin, current.elevenLabsKey, current.audioModel)))
          : medium === "video"
            ? videoCatalogue.list
            : medium === "text"
              ? catalogue.listTextModels
              : catalogue.listImageModels,
      "models.imagePricing": ({ id }) => catalogue.imagePricing(id),
      "run.image": (request) => runs.image(request),
      "node.run": ({ project, shapeId, downstream, scope, rendered, steps }) => featureOn("nodes", () => nodeRuns.run({ project, ids: [shapeId], downstream, scope, rendered, expect: steps })),
      "chain.run": ({ project, shapeIds, rendered, steps }) => featureOn("nodes", () => nodeRuns.run({ project, ids: shapeIds, rendered, expect: steps })),
      "node.useVersion": ({ project, shapeId, versionId }) => featureOn("nodes", () => nodeRuns.useVersion(project, shapeId, versionId)),
      "node.removeVersion": ({ project, shapeId, versionId }) => featureOn("nodes", () => nodeRuns.removeVersion(project, shapeId, versionId)),
      "node.renders": ({ project, files }) => nodeRuns.renders(project, files),
      "flow.save": ({ project, shapeIds, name, summary }) =>
        featureOn("nodes", () => Effect.gen(function* () {
          const made = flowContent(project, yield* rooms.read(project), shapeIds, name);
          if ("error" in made) return yield* unframedError("bad_request", made.error);
          const saved = yield* presets.save({ name, summary: summary ?? "", content: made.content });
          return { preset: saved.preset, droppedWires: made.droppedWires };
        })),
      "run.text": (request) => runs.text(request),
      "text.complete": (request) => runs.complete(request),
      "run.subscribe": ({ project }) => runs.subscribe(project),
      "recipe.read": ({ project, shapeId }) =>
        runs.recipe(project, shapeId).pipe(
          Effect.catchIf(
            (error: UnframedError) => error.code === "not_found",
            (error) =>
              Effect.flatMap(renderJobs.placeholderRecipe(project, shapeId), (recipe): Effect.Effect<ResultRecipe, UnframedError> =>
                recipe ? Effect.succeed(recipe) : Effect.fail(error),
              ),
          ),
        ),
      "recipe.copy": ({ project, from, sidecar, file }) => runs.copyRecipe(project, from, sidecar, file),
      "video.start": (request) => renderJobs.start(request),
      "video.poll": (request) => renderJobs.poll(request),
      "video.forget": ({ project, jobId }) => renderJobs.forget(project, jobId),
      "library.list": () => presets.list,
      "library.save": (input) => presets.save(input),
      "library.delete": ({ id }) => presets.remove(id),
      "library.copyFiles": ({ project, files }) => presets.serialised(copyPresetFiles(media, project, files)),
      "providers.getStatuses": ({ refresh, projectId }) =>
        Effect.flatMap(projectId === undefined ? Effect.succeed(undefined) : projects.folder(projectId), (projectFolder) =>
          detection.statuses({ ...(refresh === undefined ? {} : { refresh }), ...(projectFolder === undefined ? {} : { projectFolder }) }),
        ),
      "orchestration.dispatchCommand": (command) => agents.dispatch(command),
      "orchestration.subscribeShell": ({ projectId, afterSequence }) => agents.subscribeShell(projectId, afterSequence),
      "orchestration.subscribeThread": ({ projectId, threadId, afterSequence }) => agents.subscribeThread(projectId, threadId, afterSequence),
      "attachments.createUploadUrl": (input) => agents.createUploadUrl(input),
      "orchestration.searchThreads": ({ projectId, query, limit }) => agents.searchThreads(projectId, query, limit),
      "orchestration.getTurnDiff": (input) => agents.turnDiff(input),
      "orchestration.getFullThreadDiff": ({ toTurnCount, ...rest }) => agents.turnDiff({ ...rest, fromTurnCount: 0, toTurnCount }),
      "motion.upload": (input) => artifacts.upload(input),
      "motion.renderStart": (input) => artifacts.renderStart(input),
      "motion.renderStatus": ({ project, id }) => artifacts.renderStatus(project, id),
      "motion.timeline": ({ project, file }) => artifacts.timeline(project, file),
      "artifact.snapshots": ({ project }) => artifacts.snapshots(project),
      "artifact.fileChanges": ({ project }) => artifacts.fileChanges(project),
      "component.pins": ({ project }) => artifacts.componentPins(project),
      "component.copy": (input) => artifacts.componentCopy(input),
      "component.updates": ({ project, shapeId }) => artifacts.componentUpdates(project, shapeId),
      "artifact.openLive": ({ project, shapeId }) => artifacts.openLive(project, shapeId),
      "kit.usage": ({ project }) =>
        Effect.gen(function* () {
          const records = yield* rooms.read(project);
          const folder = yield* Effect.promise(() => media.folder(project));
          if (folder === undefined) return yield* unframedError("not_found", `There is no project named "${projectSlug(project)}".`);
          return yield* Effect.tryPromise({
            try: () => kitUsage(records, folder),
            catch: (error) => unframedError("internal", `Could not read the uses of the kit: ${errorText(error)}`),
          });
        }),
      "kit.saveToLibrary": ({ project, name, summary }) =>
        Effect.gen(function* () {
          if (name.trim() === "") return yield* unframedError("bad_request", "Give it a name.");
          const kit = kitOf(yield* rooms.read(project));
          if (kit === null) return yield* unframedError("bad_request", "This project has no kit yet.");
          const { from: _link, ...definition } = kit;
          return yield* presets.saveKit({ name, summary, kit: definition });
        }),
      "kit.updateInLibrary": ({ project }) =>
        Effect.gen(function* () {
          const kit = kitOf(yield* rooms.read(project));
          if (kit === null) return yield* unframedError("bad_request", "This project has no kit yet.");
          if (kit.from === undefined) return yield* unframedError("bad_request", "This kit is not linked to your library.");
          const { from, ...definition } = kit;
          return yield* presets.updateKit({ id: from.presetId, kit: definition, knownRevision: from.revision });
        }),
      "kit.exportFile": ({ project, format }) =>
        Effect.gen(function* () {
          const kit = kitOf(yield* rooms.read(project));
          if (kit === null) return yield* unframedError("bad_request", "This project has no kit yet.");
          const folder = yield* Effect.promise(() => media.folder(project));
          if (folder === undefined) return yield* unframedError("not_found", `There is no project named "${projectSlug(project)}".`);
          return yield* Effect.tryPromise({
            try: () => exportKit(folder, kit, format),
            catch: (error) => unframedError("internal", `Could not write the export: ${errorText(error)}`),
          });
        }),
      "artifact.sourceTree": ({ project, file }) => artifacts.sourceTree(project, file),
      "artifact.prepareEdit": ({ project, shapeId }) => featureOn("element-editing", () => artifacts.prepareEdit(project, shapeId)),
      "artifact.edit": ({ project, shapeId, baseFile, edits }) => featureOn("element-editing", () => artifacts.edit(project, shapeId, baseFile, [...edits])),
      "artifact.applyDials": ({ project, shapeId, baseFile, values }) => artifacts.applyDials(project, shapeId, baseFile, values),
      "artifact.images": ({ project, originalNames }) => artifacts.images(project, originalNames !== false),
      "legacyImport.status": ({ project }) => legacy.status(project),
      "legacyImport.report": ({ project }) => legacy.report(project),
      "legacyImport.markSeen": ({ project }) => legacy.markSeen(project),
      "legacyImport.retry": ({ project }) => legacy.retry(project),
      "testCanvas.read": ({ project }) =>
        testOnly(() =>
          Effect.all({ clock: rooms.clock(project), records: Effect.map(rooms.read(project), (records) => [...records]) }),
        ),
      "testCanvas.apply": ({ project, change, origin }) =>
        testOnly(() =>
          Effect.map(
            rooms.apply(project, { put: change.put as ReadonlyArray<TLRecord>, remove: change.remove }, origin),
            (applied) => ({ clock: applied.clock, inverse: { put: [...applied.inverse.put], remove: [...applied.inverse.remove] } }),
          ),
        ),
      "testCanvas.changedSince": ({ project, recordIds, clock }) =>
        testOnly(() => Effect.map(rooms.changedSince(project, recordIds, clock), (ids) => ({ ids: [...ids] }))),
    });
  }),
);
