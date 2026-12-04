import type { TLRecord } from "@tldraw/tlschema";
import { unframedError, type Kit, type StartKit, type Token } from "@unframed/contracts";
import { HOME_FOLDERS_KEY, readHomeFolders, type HomeFolders } from "@unframed/domain";
import * as Effect from "effect/Effect";
import type { CanvasRooms } from "./canvas/rooms.ts";
import { errorText, logError } from "./log.ts";
import type { PreferencesStore } from "./preferencesStore.ts";

const DOCUMENT_ID = "document:document";

export const kitOfStart = ({ presetId, revision, definition }: StartKit): Kit => {
  const tokens = structuredClone(definition.tokens) as unknown as Token[];
  const guidance = definition.guidance === undefined ? {} : { guidance: definition.guidance };
  return {
    format: 1,
    name: definition.name,
    modes: [...definition.modes],
    tokens,
    ...guidance,
    from: { presetId, revision, base: { modes: [...definition.modes], tokens: structuredClone(tokens), ...guidance } },
  };
};

export const writeStartKit = (rooms: typeof CanvasRooms.Service, project: string, start: StartKit) =>
  Effect.gen(function* () {
    const records = yield* rooms.read(project);
    const document = records.find((record) => record.id === DOCUMENT_ID) ?? { id: DOCUMENT_ID, typeName: "document", gridSize: 10, name: "", meta: {} };
    const meta = document.meta as Record<string, unknown>;
    const unframed = (meta.unframed ?? {}) as Record<string, unknown>;
    const next = { ...document, meta: { ...meta, unframed: { ...unframed, kit: kitOfStart(start) } } } as unknown as TLRecord;
    yield* rooms.apply(project, { put: [next], remove: [] }, { kind: "server", id: "home:new-project" });
  }).pipe(Effect.mapError((error) => unframedError("bad_request", `Created "${project}", but could not apply the kit: ${error.message}`)));

export const updateHomeFolders = (preferences: typeof PreferencesStore.Service, change: (state: HomeFolders) => HomeFolders) =>
  Effect.gen(function* () {
    const stored = (yield* preferences.get([HOME_FOLDERS_KEY]))[HOME_FOLDERS_KEY];
    if (stored === undefined) return;
    const before = readHomeFolders(stored);
    const after = change(before);
    if (after !== before) yield* preferences.set(HOME_FOLDERS_KEY, after);
  }).pipe(Effect.catch((error) => Effect.sync(() => logError(`could not update the project folders: ${errorText(error)}`))));
