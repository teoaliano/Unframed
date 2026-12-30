import { readdir, readFile, stat } from "node:fs/promises";
import { extname, join } from "node:path";
import type { TLRecord } from "@tldraw/tlschema";
import { isBareFileName, unframedError, type ArtifactImage, type DialSkip, type OffTokenFound, type SourceEdit, type SourceTreeElement } from "@unframed/contracts";
import { ARTIFACT_SIZE_LIMIT, artifactTitle, compiledFileName, projectSlug, readComponentSheet, shapeKind, sidecarFileName, type ArtifactKind } from "@unframed/domain";
import { applyDialDefaults, applySourceEdits, offTokenValues, summaryLines, ruleLockHit, sourceTreeOf, stampElementIds } from "@unframed/domain/html";
import { isMotionEdit } from "@unframed/domain/motion";
import type { CommittedChange } from "../canvas/rooms.ts";
import { byteSize, isHtmlFileName, prepareArtifactHtml, prepareComponentHtml, tooLargeMessage } from "./artifactHtml.ts";
import { kitOf } from "../kits/tokensFile.ts";
import { ensureBridge, ensureComponentLibrary, ensureCompiledComponent, ensureLibrary, writeEditArtifact } from "./artifactStore.ts";
import { instanceDeclarations, pinComponents } from "./componentRegistry.ts";

const motionKindOf = (type: string | undefined): string | undefined =>
  type === "color" ? "colour" : type === "dimension" ? "number" : type === "easing" || type === "duration" ? type : undefined;

const BRIDGE_PRESENT = /unframed-dials\.js/i;
const RUNTIME_PRESENT = /data-hyperframes-preview-runtime|hyperframes-runtime\.js|hyperframe\.runtime\.iife\.js/i;
const IMAGE_EXTENSIONS = new Set([".png", ".jpg", ".jpeg", ".webp", ".gif", ".svg"]);
const PREPARE_EDIT = "Element ids added";

interface EditServiceDeps {
  readonly folder: (project: string) => Promise<string | undefined>;
  readonly read: (project: string) => Promise<ReadonlyArray<TLRecord>>;
  readonly swapFile: (project: string, shapeId: string, from: string, to: string) => Promise<string>;
  readonly landFile: (project: string, shapeId: string, from: string, to: string, held?: Readonly<Record<string, unknown>>) => Promise<string>;
}

type Origin = CommittedChange["origin"];

const artifactShape = (records: ReadonlyArray<TLRecord>, shapeId: string) => {
  const record = records.find((candidate) => candidate.id === shapeId);
  const shape = record?.typeName === "shape" ? record : undefined;
  const kind = shape === undefined ? undefined : shapeKind(shape.type);
  if (shape === undefined || (kind !== "page" && kind !== "motion" && kind !== "component")) throw unframedError("not_found", `There is no page or motion ${shapeId} on this canvas.`);
  return { kind, props: shape.props as { file?: unknown; title?: unknown; fileName?: unknown; lockedElements?: unknown } };
};

const lockedBy = (elementId: string, locked: ReadonlySet<string>, byId: ReadonlyMap<string, { parent: string | null; name: string }>): string | undefined => {
  for (let id: string | null = elementId; id !== null; id = byId.get(id)?.parent ?? null) {
    if (locked.has(id)) return id;
  }
  return undefined;
};

const folderOf = async (deps: EditServiceDeps, project: string): Promise<string> => {
  const dir = await deps.folder(project);
  if (dir === undefined) throw unframedError("not_found", `There is no project named "${projectSlug(project)}".`);
  return dir;
};

const isReady = (html: string, kind: ArtifactKind): boolean =>
  BRIDGE_PRESENT.test(html) && (kind !== "motion" || RUNTIME_PRESENT.test(html)) && stampElementIds(html) === html;

const kindOfFile = (records: ReadonlyArray<TLRecord>, file: string): ArtifactKind =>
  records.some((record) => record.typeName === "shape" && record.type === "motion" && (record.props as { file?: unknown }).file === file) ? "motion" : "page";

export const artifactEditService = (deps: EditServiceDeps) => {
  const fileOrigins = new Map<string, Origin>();
  const keyOf = (project: string, shapeId: string) => `${projectSlug(project)}\u0000${shapeId}`;

  const stillOn = (project: string, shapeId: string, kind: ArtifactKind, file: unknown, baseFile: string): void => {
    if (file === baseFile) return;
    const origin = fileOrigins.get(keyOf(project, shapeId));
    const reason = origin?.kind === "server" && origin.id.startsWith("chat:") ? "agent" : "elsewhere";
    throw unframedError("conflict", `This ${kind} changed while you were editing it.`, { reason });
  };

  const saveEdit = async (dir: string, input: Parameters<typeof writeEditArtifact>[1]): Promise<{ file: string; bytes: number }> => {
    if (byteSize(input.html) > ARTIFACT_SIZE_LIMIT) throw unframedError("bad_request", tooLargeMessage(input.kind, byteSize(input.html)));
    await (input.kind === "motion" ? ensureLibrary(dir) : input.kind === "component" ? ensureComponentLibrary(dir) : ensureBridge(dir));
    return writeEditArtifact(dir, input);
  };

  return {
  committed: (project: string, change: CommittedChange): void => {
    for (const record of change.records.values()) {
      if (record.typeName !== "shape" || (record.type !== "page" && record.type !== "motion")) continue;
      if (typeof (record.props as { file?: unknown }).file === "string") fileOrigins.set(keyOf(project, record.id), change.origin);
    }
  },

  sourceTree: async (project: string, file: string): Promise<{ ready: boolean; elements: SourceTreeElement[]; offTokens: OffTokenFound[] }> => {
    const dir = await folderOf(deps, project);
    if (!isBareFileName(file)) throw unframedError("bad_request", "That is not a file in this project.");
    if (!isHtmlFileName(file)) throw unframedError("not_found", `No file ${file} in this project.`);
    let html: string;
    try {
      html = await readFile(join(dir, file), "utf8");
    } catch {
      throw unframedError("not_found", `No file ${file} in this project.`);
    }
    const records = await deps.read(project);
    const kit = kitOf(records);
    return { ready: isReady(html, kindOfFile(records, file)), elements: sourceTreeOf(html), offTokens: kit === null ? [] : offTokenValues(html, kit) };
  },

  prepareEdit: async (project: string, shapeId: string): Promise<{ file: string }> => {
    const dir = await folderOf(deps, project);
    const record = (await deps.read(project)).find((candidate) => candidate.id === shapeId);
    const shape = record?.typeName === "shape" ? record : undefined;
    const kind = shape === undefined ? undefined : shapeKind(shape.type);
    if (shape === undefined || (kind !== "page" && kind !== "motion" && kind !== "component")) throw unframedError("not_found", `There is no page or motion ${shapeId} on this canvas.`);
    const props = shape.props as { file?: unknown; title?: unknown; fileName?: unknown };
    const file = typeof props.file === "string" ? props.file : "";
    if (file === "") throw unframedError("not_found", `This ${kind} has no file yet.`);
    const html = await readFile(join(dir, file), "utf8").catch(() => {
      throw unframedError("not_found", `No file ${file} in this project.`);
    });
    const records = await deps.read(project);
    if (kind === "component") {
      const prepared = prepareComponentHtml(html);
      if (prepared === html) return { file };
      const sheet = readComponentSheet(prepared);
      if (!sheet.ok) throw unframedError("bad_request", sheet.refusal);
      const written = await saveEdit(dir, { kind, html: prepared, title: artifactTitle(props), of: file, shapeId, edits: [PREPARE_EDIT], tag: sheet.sheet.declaration.tag });
      return { file: written.file };
    }
    const prepared = (await pinComponents(dir, records, isReady(html, kind) ? html : prepareArtifactHtml(html, kind))).html;
    if (prepared === html) return { file };
    const written = await saveEdit(dir, {
      kind,
      html: prepared,
      title: artifactTitle(props),
      of: file,
      shapeId,
      edits: [PREPARE_EDIT],
    });
    return { file: await deps.swapFile(project, shapeId, file, written.file) };
  },

  edit: async (project: string, shapeId: string, baseFile: string, edits: readonly SourceEdit[]): Promise<{ file: string; summary: string[] }> => {
    const dir = await folderOf(deps, project);
    const records = await deps.read(project);
    const { kind, props } = artifactShape(records, shapeId);
    stillOn(project, shapeId, kind, props.file, baseFile);
    if (edits.length === 0) throw unframedError("bad_request", "There is nothing to save.");
    const html = await readFile(join(dir, baseFile), "utf8").catch(() => {
      throw unframedError("not_found", `No file ${baseFile} in this project.`);
    });
    const tree = sourceTreeOf(html);
    const byId = new Map(tree.map((entry) => [entry.id, { parent: entry.parent, name: entry.name }]));
    const locked = new Set(Array.isArray(props.lockedElements) ? (props.lockedElements as string[]) : []);
    if (locked.size > 0) {
      for (const edit of edits) {
        if (isMotionEdit(edit)) continue;
        if (edit.type === "componentRule") {
          const hit = ruleLockHit(html, edit.rule.selector, [...locked]);
          if (hit !== null) throw unframedError("bad_request", `${byId.get(hit)?.name ?? hit} is locked. Unlock it in Layers to edit it.`);
          continue;
        }
        if (edit.type === "attribute" || edit.type === "hide" || edit.type === "componentUpdate" || edit.elementId === undefined) continue;
        const holder = lockedBy(edit.elementId, locked, byId);
        if (holder !== undefined) throw unframedError("bad_request", `${byId.get(holder)?.name ?? holder} is locked. Unlock it in Layers to edit it.`);
      }
    }
    const kit = kitOf(records);
    for (const edit of edits) {
      if (edit.type !== "componentUpdate") continue;
      const sheet = isBareFileName(edit.to) ? await readFile(join(dir, edit.to), "utf8").catch(() => undefined) : undefined;
      const read = sheet === undefined ? undefined : readComponentSheet(sheet);
      if (read === undefined || !read.ok || read.sheet.declaration.tag !== edit.tag) throw unframedError("bad_request", "That component version is not in this project.");
      await ensureCompiledComponent(dir, compiledFileName(edit.to));
    }
    const result = applySourceEdits(html, edits, kind, kit, await instanceDeclarations(dir, records, html), {
      lockedElements: locked,
      tokenKind: (name) => motionKindOf(kit?.tokens.find((token) => token.path === name)?.type),
    });
    if (!result.ok) throw unframedError("bad_request", result.refusal);
    for (const edit of edits) {
      if (edit.type !== "image") continue;
      const info = await stat(join(dir, edit.file)).catch(() => undefined);
      if (info === undefined || !info.isFile()) throw unframedError("bad_request", `No file ${edit.file} in this project.`);
    }
    const ready = kind === "component" ? prepareComponentHtml(result.html) : prepareArtifactHtml(result.html, kind);
    let tag: string | undefined;
    if (kind === "component") {
      const sheet = readComponentSheet(ready);
      if (!sheet.ok) throw unframedError("bad_request", sheet.refusal);
      tag = sheet.sheet.declaration.tag;
    }
    const prepared = kind === "component" ? ready : (await pinComponents(dir, records, ready)).html;
    const written = await saveEdit(dir, { kind, html: prepared, title: artifactTitle(props), of: baseFile, shapeId, edits: result.summary, tag });
    return { file: written.file, summary: result.summary };
  },

  landEdit: async (project: string, shapeId: string, from: string, to: string, held: Readonly<Record<string, unknown>> | undefined): Promise<{ file: string }> => {
    const dir = await folderOf(deps, project);
    artifactShape(await deps.read(project), shapeId);
    if (!isBareFileName(to)) throw unframedError("bad_request", "That is not a file in this project.");
    const info = await stat(join(dir, to)).catch(() => undefined);
    if (info === undefined || !info.isFile()) throw unframedError("not_found", `No file ${to} in this project.`);
    return { file: await deps.landFile(project, shapeId, from, to, held) };
  },

  applyDials: async (project: string, shapeId: string, baseFile: string, values: Readonly<Record<string, string | number | boolean>>): Promise<{ file: string; written: string[]; skipped: DialSkip[] }> => {
    const dir = await folderOf(deps, project);
    const records = await deps.read(project);
    const { kind, props } = artifactShape(records, shapeId);
    if (kind === "component") throw unframedError("bad_request", "A component's parameters are set where it is used.");
    stillOn(project, shapeId, kind, props.file, baseFile);
    if (Object.keys(values).length === 0) throw unframedError("bad_request", "There is nothing to apply.");
    const html = await readFile(join(dir, baseFile), "utf8").catch(() => {
      throw unframedError("not_found", `No file ${baseFile} in this project.`);
    });
    const result = applyDialDefaults(html, values);
    if (!result.ok) throw unframedError("bad_request", result.refusal);
    if (result.written.length === 0) return { file: baseFile, written: [], skipped: result.skipped };
    const prepared = (await pinComponents(dir, records, prepareArtifactHtml(result.html, kind))).html;
    const written = await saveEdit(dir, { kind, html: prepared, title: artifactTitle(props), of: baseFile, shapeId, edits: summaryLines(result.written.map((path) => `Applied ${path}`)) });
    return { file: written.file, written: result.written, skipped: result.skipped };
  },

  images: async (project: string, originalNames: boolean): Promise<{ images: ArtifactImage[] }> => {
    const dir = await folderOf(deps, project);
    const names = await readdir(dir).catch(() => [] as string[]);
    const images = await Promise.all(
      names
        .filter((name) => IMAGE_EXTENSIONS.has(extname(name).toLowerCase()) && isBareFileName(name))
        .map(async (file) => {
          const info = await stat(join(dir, file));
          if (!info.isFile()) return undefined;
          const fileName = originalNames
            ? await readFile(join(dir, sidecarFileName(file)), "utf8")
                .then((text) => {
                  const original = (JSON.parse(text) as { fileName?: unknown }).fileName;
                  return typeof original === "string" && original !== "" ? original : file;
                })
                .catch(() => file)
            : file;
          return { file, fileName, at: info.mtimeMs };
        }),
    );
    return { images: images.flatMap((image) => (image === undefined ? [] : [image])).sort((a, b) => b.at - a.at) };
  },
};
};
