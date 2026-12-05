import * as Schema from "effect/Schema";
import * as Rpc from "effect/unstable/rpc/Rpc";
import { UnframedError } from "./errors.ts";
import { KitDefinition, KitExportFormat } from "./kits.ts";

const KitBody = Schema.Struct({
  modes: Schema.Array(Schema.String),
  tokens: KitDefinition.fields.tokens,
  guidance: Schema.optionalKey(Schema.String),
});

export const KitDraft = Schema.Struct({
  ...KitBody.fields,
  name: Schema.String,
  source: Schema.Literals(["agent", "extraction"]),
  at: Schema.String,
});
export type KitDraft = typeof KitDraft.Type;

export const AppKit = Schema.Struct({
  format: Schema.Literal(2),
  id: Schema.String,
  name: Schema.String,
  version: Schema.Number,
  ...KitBody.fields,
  guidanceSummary: Schema.optionalKey(Schema.String),
});
export type AppKit = typeof AppKit.Type;

export const KitEntry = Schema.Struct({
  ...AppKit.fields,
  shipped: Schema.Boolean,
  draft: Schema.optionalKey(KitDraft),
});
export type KitEntry = typeof KitEntry.Type;

export const KitRef = Schema.Struct({ id: Schema.String, name: Schema.String, version: Schema.Number });
export type KitRef = typeof KitRef.Type;

export const ProjectKitUse = Schema.Struct({ id: Schema.String, pages: Schema.Number });
export type ProjectKitUse = typeof ProjectKitUse.Type;

export const KitsList = Rpc.make("kits.list", {
  success: Schema.Struct({ kits: Schema.Array(KitEntry) }),
  error: UnframedError,
});

export const KitsCreate = Rpc.make("kits.create", {
  payload: Schema.Struct({ name: Schema.String, kit: Schema.optionalKey(KitDefinition) }),
  success: Schema.Struct({ kit: KitEntry }),
  error: UnframedError,
});

export const KitsSave = Rpc.make("kits.save", {
  payload: Schema.Struct({ id: Schema.String, kit: KitDefinition }),
  success: Schema.Struct({ kit: KitEntry }),
  error: UnframedError,
});

export const KitsDuplicate = Rpc.make("kits.duplicate", {
  payload: Schema.Struct({ id: Schema.String }),
  success: Schema.Struct({ kit: KitEntry }),
  error: UnframedError,
});

export const KitsUsage = Rpc.make("kits.usage", {
  payload: Schema.Struct({ id: Schema.String }),
  success: Schema.Struct({ projects: Schema.Array(Schema.Struct({ project: Schema.String, pages: Schema.Number })) }),
  error: UnframedError,
});

export const KitsRemove = Rpc.make("kits.remove", {
  payload: Schema.Struct({ id: Schema.String }),
  success: Schema.Struct({ ok: Schema.Literal(true), fellBack: Schema.Number }),
  error: UnframedError,
});

export const KitsSetDraft = Rpc.make("kits.setDraft", {
  payload: Schema.Struct({ id: Schema.String, kit: KitDefinition, source: KitDraft.fields.source }),
  success: Schema.Struct({ kit: KitEntry }),
  error: UnframedError,
});

export const KitsSaveDraft = Rpc.make("kits.saveDraft", {
  payload: Schema.Struct({ id: Schema.String }),
  success: Schema.Struct({ kit: KitEntry }),
  error: UnframedError,
});

export const KitsDiscardDraft = Rpc.make("kits.discardDraft", {
  payload: Schema.Struct({ id: Schema.String }),
  success: Schema.Struct({ kit: KitEntry }),
  error: UnframedError,
});

export const KitsProject = Rpc.make("kits.project", {
  payload: Schema.Struct({ project: Schema.String }),
  success: Schema.Struct({ defaultKit: Schema.NullOr(Schema.String), used: Schema.Array(ProjectKitUse) }),
  error: UnframedError,
});

export const KitsSetDefault = Rpc.make("kits.setDefault", {
  payload: Schema.Struct({ project: Schema.String, id: Schema.NullOr(Schema.String) }),
  success: Schema.Struct({ clock: Schema.Number }),
  error: UnframedError,
});

export const ShapeKitValue = Schema.Union([KitRef, Schema.Struct({ id: Schema.Null })]);
export type ShapeKitValue = typeof ShapeKitValue.Type;

export const PageSetKit = Rpc.make("page.setKit", {
  payload: Schema.Struct({ project: Schema.String, shapeId: Schema.String, id: Schema.NullOr(Schema.String), mode: Schema.optionalKey(Schema.String) }),
  success: Schema.Struct({ file: Schema.String, kit: ShapeKitValue, put: Schema.Array(Schema.Unknown) }),
  error: UnframedError,
});

export const KitsExport = Rpc.make("kits.export", {
  payload: Schema.Struct({ id: Schema.String, project: Schema.String, format: KitExportFormat }),
  success: Schema.Struct({ file: Schema.String }),
  error: UnframedError,
});

export const KitsChanged = Rpc.make("kits.subscribe", {
  success: Schema.Struct({ id: Schema.String, version: Schema.Number }),
  error: UnframedError,
  stream: true,
});

export const KitExtractEvent = Schema.Union([
  Schema.Struct({ stage: Schema.Literal("reading") }),
  Schema.Struct({ stage: Schema.Literal("done"), kit: KitEntry, added: Schema.Number, skipped: Schema.Number }),
  Schema.Struct({ stage: Schema.Literal("failed"), message: Schema.String }),
]);
export type KitExtractEvent = typeof KitExtractEvent.Type;

export const KitsExtract = Rpc.make("kits.extract", {
  payload: Schema.Struct({ id: Schema.optionalKey(Schema.String), name: Schema.optionalKey(Schema.String), text: Schema.String }),
  success: KitExtractEvent,
  error: UnframedError,
  stream: true,
});
