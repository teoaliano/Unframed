import { mkdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import type { TLRecord } from "@tldraw/tlschema";
import { TLDOCUMENT_ID } from "@tldraw/tlschema";
import { isBareFileName, unframedError, UnframedError, type AppKit, type KitDefinition, type KitDraft, type KitEntry, type KitExportFormat, type KitExtractEvent, type KitRef } from "@unframed/contracts";
import {
  artifactTitle,
  asKit,
  documentKits,
  extractionDraft,
  KIT_EXTRACT_SYSTEM_PROMPT,
  KIT_SUMMARY_SYSTEM_PROMPT,
  kitExtractPrompt,
  kitSummaryPrompt,
  parseExtraction,
  referenceValues,
  kitAttribute,
  kitUses,
  projectSlug,
  shapeKit,
  shapeKitId,
  withDocumentKits,
  withKitAttribute,
  withShapeKit,
  type DocumentKits,
  type ShapeKit,
} from "@unframed/domain";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as PubSub from "effect/PubSub";
import * as Queue from "effect/Queue";
import * as Stream from "effect/Stream";
import { writeFileAtomic } from "../atomicFile.ts";
import { CanvasRooms, type Applied, type CanvasChange, type ChangeOrigin } from "../canvas/rooms.ts";
import { PresetStore } from "../library/presetStore.ts";
import { errorText, logError } from "../log.ts";
import { OpenProjects } from "../openProjects.ts";
import { Projects } from "../projects.ts";
import { Config } from "../services.ts";
import { SettingsStore } from "../settingsStore.ts";
import { writeEditArtifact } from "../artifacts/artifactStore.ts";
import { exportKit } from "./kitFiles.ts";
import { KitFiles, kitOfEntry, KITS_FOLDER, type KitChange } from "./kitStore.ts";
import { kitOf, useKitsV2 } from "./tokensFile.ts";

declare const __UNFRAMED_SHIPPED_KITS__: Record<string, string> | undefined;

const shippedKitText = (installRoot: string) => (folder: string): Promise<string | undefined> =>
  typeof __UNFRAMED_SHIPPED_KITS__ === "object"
    ? Promise.resolve(__UNFRAMED_SHIPPED_KITS__[folder] === undefined ? undefined : Buffer.from(__UNFRAMED_SHIPPED_KITS__[folder], "base64").toString("utf8"))
    : readFile(join(installRoot, "assets", "design-md", folder, "DESIGN.md"), "utf8").catch(() => undefined);

const KIT_ORIGIN: ChangeOrigin = { kind: "server", id: "kits" };
const MIGRATION_FILE = "migrated.json";

interface Migrated {
  library?: boolean;
  presets: Record<string, string>;
}

export type AgentComplete = (input: { readonly system: string; readonly prompt: string; readonly signal?: AbortSignal; readonly timeoutMs?: number }) => Promise<{ readonly text: string | undefined } | { readonly noAgent: true }>;

const NO_AGENT = "Extracting tokens needs Claude or Codex connected. Connect one in Settings.";
const EXTRACT_TIMEOUT_MS = 10 * 60_000;

export interface PageKitChange {
  readonly change: CanvasChange;
  readonly file: string;
  readonly kit: ShapeKit;
  readonly before: TLRecord;
  readonly after: TLRecord;
}

const failure = (error: unknown): UnframedError => (error instanceof UnframedError ? error : unframedError("internal", errorText(error)));

const copyOf = (kit: KitEntry): AppKit => {
  const { shipped: _shipped, draft: _draft, ...rest } = kit;
  return rest;
};

const refOf = (kit: AppKit): KitRef => ({ id: kit.id, name: kit.name, version: kit.version });

const isArtifact = (record: TLRecord): record is TLRecord & { type: "page" | "motion"; props: Record<string, unknown> } => record.typeName === "shape" && (record.type === "page" || record.type === "motion");

export class AppKits extends Context.Service<
  AppKits,
  {
    readonly files: KitFiles;
    readonly list: Effect.Effect<KitEntry[], UnframedError>;
    readonly create: (name: string, kit?: KitDefinition) => Effect.Effect<KitEntry, UnframedError>;
    readonly save: (id: string, kit: KitDefinition) => Effect.Effect<KitEntry, UnframedError>;
    readonly duplicate: (id: string) => Effect.Effect<KitEntry, UnframedError>;
    readonly setDraft: (id: string, kit: KitDefinition, source: KitDraft["source"]) => Effect.Effect<KitEntry, UnframedError>;
    readonly saveDraft: (id: string) => Effect.Effect<KitEntry, UnframedError>;
    readonly discardDraft: (id: string) => Effect.Effect<KitEntry, UnframedError>;
    readonly usage: (id: string) => Effect.Effect<Array<{ project: string; pages: number }>, UnframedError>;
    readonly remove: (id: string) => Effect.Effect<{ fellBack: number }, UnframedError>;
    readonly project: (project: string) => Effect.Effect<{ defaultKit: string | null; used: Array<{ id: string; pages: number }> }, UnframedError>;
    readonly setDefault: (project: string, id: string | null) => Effect.Effect<Applied, UnframedError>;
    readonly pageKitChange: (project: string, shapeId: string, id: string | null, mode?: string) => Effect.Effect<PageKitChange, UnframedError>;
    readonly forWrite: (project: string, records: ReadonlyArray<TLRecord>, target: TLRecord | undefined, html: string) => Effect.Effect<{ html: string; kit: ShapeKit } | undefined, UnframedError>;
    readonly exportFile: (id: string, project: string, format: KitExportFormat) => Effect.Effect<{ file: string }, UnframedError>;
    readonly changes: Stream.Stream<{ id: string; version: number }>;
    readonly extract: (input: { readonly id?: string; readonly name?: string; readonly text: string }) => Stream.Stream<KitExtractEvent, UnframedError>;
    readonly useAgent: (complete: AgentComplete) => void;
  }
>()("unframed/engine/AppKits") {}

export const appKitsLayer = Layer.effect(
  AppKits,
  Effect.gen(function* () {
    const config = yield* Config;
    const settings = yield* SettingsStore;
    const rooms = yield* CanvasRooms;
    const projects = yield* Projects;
    const openProjects = yield* OpenProjects;
    const presets = yield* PresetStore;
    const context = yield* Effect.context<never>();
    const run = <A, E>(effect: Effect.Effect<A, E>): Promise<A> => Effect.runPromiseWith(context)(effect);
    const on = config.features.has("kits-v2");
    useKitsV2(on);

    const outputDir = () => run(settings.outputDir);
    const files = new KitFiles(outputDir, shippedKitText(config.installRoot));
    const published = yield* PubSub.unbounded<{ id: string; version: number }>();
    const open = new Set<string>();
    let agent: AgentComplete | undefined;

    const attempt = <A>(task: () => Promise<A>) => Effect.tryPromise({ try: task, catch: failure });

    const readDocument = (records: ReadonlyArray<TLRecord>): TLRecord =>
      records.find((record) => record.id === TLDOCUMENT_ID) ?? ({ id: TLDOCUMENT_ID, typeName: "document", gridSize: 10, name: "", meta: {} } as unknown as TLRecord);

    const documentPut = (records: ReadonlyArray<TLRecord>, kits: DocumentKits): TLRecord => {
      const document = readDocument(records);
      return { ...document, meta: withDocumentKits(document.meta, kits) } as unknown as TLRecord;
    };

    const kitsIn = (records: ReadonlyArray<TLRecord>): DocumentKits => documentKits(records) ?? { defaultKit: null, kits: {} };

    const migrated = async (): Promise<Migrated> => {
      const text = await readFile(join(await outputDir(), KITS_FOLDER, MIGRATION_FILE), "utf8").catch(() => undefined);
      if (text === undefined) return { presets: {} };
      try {
        const value = JSON.parse(text) as Migrated;
        return { ...value, presets: value.presets ?? {} };
      } catch {
        return { presets: {} };
      }
    };

    const writeMigrated = async (value: Migrated) => {
      const folder = join(await outputDir(), KITS_FOLDER);
      await mkdir(folder, { recursive: true });
      await writeFileAtomic(join(folder, MIGRATION_FILE), `${JSON.stringify(value, null, 2)}\n`);
    };

    let libraryMigration: Promise<Migrated> | undefined;
    const migrateLibrary = (): Promise<Migrated> => {
      libraryMigration ??= (async () => {
        const state = await migrated();
        if (state.library === true) return state;
        const { presets: entries } = await run(presets.list);
        if (!entries.some((preset) => preset.kind === "kit" && state.presets[preset.id] === undefined)) return state;
        for (const preset of entries) {
          if (preset.kind !== "kit" || state.presets[preset.id] !== undefined) continue;
          const kit = preset.kit as KitDefinition;
          const made = await files.create(preset.name, { name: preset.name, modes: kit.modes, tokens: kit.tokens, ...(kit.guidance === undefined ? {} : { guidance: kit.guidance }) }, { uniqueName: true });
          state.presets[preset.id] = made.id;
        }
        const next = { ...state, library: true };
        await writeMigrated(next);
        return next;
      })();
      return libraryMigration;
    };

    const sameTokens = (a: { readonly tokens: ReadonlyArray<unknown>; readonly modes: ReadonlyArray<string> }, b: { readonly tokens: ReadonlyArray<unknown>; readonly modes: ReadonlyArray<string> }) =>
      JSON.stringify(a.tokens) === JSON.stringify(b.tokens) && JSON.stringify(a.modes) === JSON.stringify(b.modes);

    const putDocument = (project: string, next: (current: DocumentKits | null) => DocumentKits | undefined) =>
      run(
        rooms.applyWhen(
          project,
          (get) => {
            const document = get(TLDOCUMENT_ID) ?? readDocument([]);
            const kits = next(documentKits([document]));
            return kits === undefined ? undefined : { put: [{ ...document, meta: withDocumentKits(document.meta, kits) } as unknown as TLRecord], remove: [] };
          },
          KIT_ORIGIN,
        ),
      );

    const migrateProject = async (project: string, records: ReadonlyArray<TLRecord>): Promise<void> => {
      if (documentKits(records) !== null) return;
      const old = kitOf(records);
      if (old === null) return;
      const state = await migrateLibrary();
      const linked = old.from === undefined ? undefined : state.presets[old.from.presetId];
      const reuse = linked === undefined ? undefined : await files.find(linked);
      const kit = reuse !== undefined && sameTokens(reuse, old) ? reuse : await files.create(old.name, { name: old.name, modes: old.modes, tokens: old.tokens, ...(old.guidance === undefined ? {} : { guidance: old.guidance }) }, { uniqueName: true });
      const copy = copyOf(kit);
      await run(
        rooms.applyWhen(
          project,
          (get) => {
            const document = get(TLDOCUMENT_ID) ?? readDocument([]);
            if (documentKits([document]) !== null) return undefined;
            const put: TLRecord[] = [{ ...document, meta: withDocumentKits(document.meta, { defaultKit: kit.id, kits: { [kit.id]: copy } }) } as unknown as TLRecord];
            for (const record of records) {
              const current = get(record.id as string);
              if (current === undefined || !isArtifact(current) || shapeKit(current) !== undefined) continue;
              put.push({ ...current, meta: withShapeKit(current.meta, refOf(copy)) } as unknown as TLRecord);
            }
            return { put, remove: [] };
          },
          KIT_ORIGIN,
        ),
      );
    };

    const refreshProject = async (project: string, only?: string): Promise<void> => {
      const current = documentKits(await run(rooms.read(project)));
      if (current === null) return;
      const fresh = new Map<string, AppKit | undefined>();
      for (const id of Object.keys(current.kits)) {
        if (only !== undefined && id !== only) continue;
        const stored = await files.find(id);
        fresh.set(id, stored === undefined ? undefined : copyOf(stored));
      }
      await putDocument(project, (now) => {
        if (now === null) return undefined;
        const next: Record<string, AppKit> = {};
        let changed = false;
        for (const [id, copy] of Object.entries(now.kits)) {
          if (!fresh.has(id)) {
            next[id] = copy;
            continue;
          }
          const stored = fresh.get(id);
          if (stored === undefined) {
            changed = true;
            continue;
          }
          if (JSON.stringify(stored) !== JSON.stringify(copy)) changed = true;
          next[id] = stored;
        }
        const defaultKit = now.defaultKit !== null && next[now.defaultKit] === undefined && now.kits[now.defaultKit] !== undefined ? null : now.defaultKit;
        return changed || defaultKit !== now.defaultKit ? { defaultKit, kits: next } : undefined;
      });
    };

    const summarise = async (id: string, version: number): Promise<void> => {
      if (agent === undefined) return;
      const kit = await files.find(id);
      if (kit === undefined || kit.shipped || kit.version !== version || kit.guidanceSummary !== undefined || kit.guidance === undefined || kit.guidance.trim() === "") return;
      const answer = await agent({ system: KIT_SUMMARY_SYSTEM_PROMPT, prompt: kitSummaryPrompt(kit.name, kit.guidance) });
      if (!("text" in answer) || answer.text === undefined || answer.text.trim() === "") return;
      await files.setSummary(id, version, answer.text.trim());
    };

    const runExtraction = async (input: { readonly id?: string; readonly name?: string; readonly text: string }, signal: AbortSignal): Promise<KitExtractEvent> => {
      if (agent === undefined) return { stage: "failed", message: NO_AGENT };
      const target = input.id === undefined ? undefined : await files.get(input.id);
      if (target?.shipped === true) return { stage: "failed", message: "Shipped kits are read-only. Duplicate it to edit." };
      const answer = await agent({ system: KIT_EXTRACT_SYSTEM_PROMPT, prompt: kitExtractPrompt(input.text), signal, timeoutMs: EXTRACT_TIMEOUT_MS });
      if (signal.aborted) return { stage: "failed", message: "Stopped." };
      if ("noAgent" in answer) return { stage: "failed", message: NO_AGENT };
      const parsed = answer.text === undefined ? undefined : parseExtraction(answer.text);
      if (parsed === undefined || parsed.tokens.length === 0) return { stage: "failed", message: "The agent found no tokens in this file." };
      const base = target === undefined ? asKit({ name: (input.name ?? parsed.name ?? "Imported kit").trim() || "Imported kit", modes: ["default"], tokens: [] }) : asKit(target.draft ?? target);
      const draft = extractionDraft(base, parsed);
      if (draft.added === 0) return { stage: "failed", message: "None of the tokens the agent found could be used." };
      const prose = input.text.replace(/^\uFEFF?---\r?\n[\s\S]*?\r?\n---[ \t]*(?:\r?\n|$)/, "").trim();
      const own = base.guidance;
      const guidance = own === undefined || own.trim() === "" || own.trim() === prose || own.trim() === input.text.trim() ? referenceValues(prose, draft.kit) : own;
      if (signal.aborted) return { stage: "failed", message: "Stopped." };
      const kit = target ?? (await files.create(await files.freeName(base.name), { name: base.name, modes: ["default"], tokens: [] }));
      const saved = await files.setDraft(kit.id, { name: kit.name, modes: draft.kit.modes, tokens: draft.kit.tokens, ...(guidance === "" ? {} : { guidance }) }, "extraction");
      return { stage: "done", kit: saved, added: draft.added, skipped: draft.skipped };
    };

    const extract = (input: { readonly id?: string; readonly name?: string; readonly text: string }) =>
      Stream.callback<KitExtractEvent, UnframedError>((queue) =>
        Effect.acquireRelease(
          Effect.sync(() => {
            const abort = new AbortController();
            Queue.offerUnsafe(queue, { stage: "reading" });
            runExtraction(input, abort.signal).then(
              (event) => {
                Queue.offerUnsafe(queue, event);
                Queue.endUnsafe(queue);
              },
              (error: unknown) => {
                Queue.offerUnsafe(queue, { stage: "failed", message: errorText(error) });
                Queue.endUnsafe(queue);
              },
            );
            return abort;
          }),
          (abort) => Effect.sync(() => abort.abort()),
        ),
      );

    if (on) {
      void migrateLibrary().catch((error) => logError(`could not move library kits into app-wide kits: ${errorText(error)}`));
      yield* rooms.afterOpen((project, room) => {
        open.add(project);
        void run(openProjects.register(project, "app-wide kits", Effect.sync(() => open.delete(project))));
        void (documentKits(room.read()) === null ? migrateProject(project, room.read()) : refreshProject(project)).catch((error) =>
          logError(`${project}: could not bring its kits up to date: ${errorText(error)}`),
        );
      });
      files.onChange((change: KitChange) => {
        void run(PubSub.publish(published, { id: change.id, version: change.version }));
        if (change.saved === true) void summarise(change.id, change.version).catch((error) => logError(`kit ${change.id}: no guidance summary: ${errorText(error)}`));
        for (const project of open) {
          void refreshProject(project, change.id).catch((error) => logError(`${project}: could not follow kit ${change.id}: ${errorText(error)}`));
        }
      });
    }

    const withCopy = (records: ReadonlyArray<TLRecord>, kits: DocumentKits, kit: KitEntry | undefined): DocumentKits =>
      kit === undefined ? kits : { ...kits, kits: { ...kits.kits, [kit.id]: copyOf(kit) } };

    const pageKitChange = (project: string, shapeId: string, id: string | null, mode?: string) =>
      attempt(async (): Promise<PageKitChange> => {
        const records = await run(rooms.read(project));
        const shape = records.find((record) => record.id === shapeId);
        if (shape === undefined || !isArtifact(shape)) throw unframedError("not_found", `There is no page or motion ${shapeId} on this canvas.`);
        const kit = id === null ? undefined : await files.get(id);
        if (kit !== undefined && mode !== undefined && !kit.modes.includes(mode)) throw unframedError("bad_request", `${kit.name} has no mode ${mode}.`);
        const props = shape.props as { file?: unknown; title?: unknown; fileName?: unknown; mode?: unknown };
        const file = typeof props.file === "string" ? props.file : "";
        let next = file;
        const folder = await run(projects.folder(project));
        if (file !== "" && folder !== undefined && isBareFileName(file)) {
          const html = await readFile(join(folder, file), "utf8").catch(() => {
            throw unframedError("not_found", `No file ${file} in this project.`);
          });
          const edited = withKitAttribute(html, id);
          if (edited !== html && kitAttribute(html) !== (id ?? "none")) {
            next = (await writeEditArtifact(folder, { kind: shape.type as "page" | "motion", html: edited, title: artifactTitle(props), of: file, shapeId, edits: ["Kit switched"] })).file;
          }
        }
        const ref: ShapeKit = kit === undefined ? { id: null } : refOf(kit);
        const kits = withCopy(records, kitsIn(records), kit);
        const nextProps = { ...props, file: next, ...(mode === undefined ? {} : { mode }) };
        if (mode === undefined && kit !== undefined && typeof props.mode === "string" && !kit.modes.includes(props.mode)) delete (nextProps as { mode?: unknown }).mode;
        const after = { ...shape, props: nextProps, meta: withShapeKit(shape.meta, ref) } as unknown as TLRecord;
        return { change: { put: [documentPut(records, kits), after], remove: [] }, file: next, kit: ref, before: shape, after };
      });

    const forWrite = (project: string, records: ReadonlyArray<TLRecord>, target: TLRecord | undefined, html: string) =>
      Effect.gen(function* () {
        if (!on) return undefined;
        let kits = documentKits(records);
        if (kits === null) {
          yield* attempt(() => migrateProject(project, records));
          kits = documentKits(yield* rooms.read(project));
          if (kits === null) return undefined;
        }
        const own = target === undefined ? undefined : shapeKit(target);
        const id = own !== undefined && own.id === null ? null : target === undefined ? kits.defaultKit : shapeKitId(kits, target);
        const copy = id === null ? undefined : kits.kits[id];
        if (copy === undefined && own === undefined) return undefined;
        const kit: ShapeKit = copy === undefined ? { id: null } : refOf(copy);
        return { html: withKitAttribute(html, copy === undefined ? null : copy.id), kit };
      });

    const usage = (id: string) =>
      attempt(async () => {
        const answer: Array<{ project: string; pages: number }> = [];
        for (const project of await run(projects.list)) {
          const records = await run(rooms.read(project)).catch(() => undefined);
          const kits = records === undefined ? null : documentKits(records);
          if (records === undefined || kits === null) continue;
          const pages = kitUses(records, kits).find((use) => use.id === id)?.pages ?? 0;
          if (pages > 0) answer.push({ project, pages });
        }
        return answer;
      });

    return AppKits.of({
      files,
      list: attempt(() => files.list()),
      create: (name, kit) => attempt(() => files.create(name, kit)),
      save: (id, kit) => attempt(() => files.save(id, kit)),
      duplicate: (id) => attempt(() => files.duplicate(id)),
      setDraft: (id, kit, source) => attempt(() => files.setDraft(id, kit, source)),
      saveDraft: (id) => attempt(() => files.saveDraft(id)),
      discardDraft: (id) => attempt(() => files.discardDraft(id)),
      usage,
      remove: (id) =>
        Effect.gen(function* () {
          const uses = yield* usage(id);
          yield* attempt(() => files.remove(id));
          return { fellBack: uses.reduce((sum, use) => sum + use.pages, 0) };
        }),
      project: (project) =>
        Effect.map(rooms.read(project), (records) => {
          const kits = documentKits(records);
          return kits === null ? { defaultKit: null, used: [] } : { defaultKit: kits.defaultKit, used: kitUses(records, kits) };
        }),
      setDefault: (project, id) =>
        Effect.gen(function* () {
          const kit = id === null ? undefined : yield* attempt(() => files.get(id));
          const applied = yield* rooms.applyWhen(
            project,
            (get) => {
              const document = get(TLDOCUMENT_ID) ?? readDocument([]);
              const kits = withCopy([], documentKits([document]) ?? { defaultKit: null, kits: {} }, kit);
              return { put: [{ ...document, meta: withDocumentKits(document.meta, { ...kits, defaultKit: id }) } as unknown as TLRecord], remove: [] };
            },
            KIT_ORIGIN,
          );
          if (applied === undefined) return yield* unframedError("internal", "The default kit could not be set.");
          return applied;
        }),
      pageKitChange,
      forWrite,
      exportFile: (id, project, format) =>
        Effect.gen(function* () {
          const kit = yield* attempt(() => files.get(id));
          const folder = yield* projects.folder(project);
          if (folder === undefined) return yield* unframedError("not_found", `There is no project named "${projectSlug(project)}".`);
          return yield* attempt(() => exportKit(folder, kitOfEntry(kit), format));
        }),
      changes: Stream.unwrap(Effect.map(PubSub.subscribe(published), (subscription) => Stream.fromSubscription(subscription))),
      extract,
      useAgent: (complete) => {
        agent = complete;
      },
    });
  }),
);
