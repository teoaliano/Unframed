import type { NativeItem, NativeItemKind } from "@unframed/contracts";
import { mediaSource, type CanvasRecord } from "../agent/canvasTools.ts";
import { artifactTitle } from "../artifacts/artifactRules.ts";
import { plainText } from "../refs.ts";

const obj = (value: unknown): Record<string, unknown> => (typeof value === "object" && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : {});

export interface ItemSources {
  readonly firstSeen: ReadonlyMap<string, string>;
  readonly chatsByShape: ReadonlyMap<string, ReadonlyArray<string>>;
  readonly fileUrl: (file: string) => string;
  readonly previewUrl: (file: string) => string | null;
  readonly stillUrl: (file: string) => string | null;
}

const TEXT_TITLE_MAX = 80;

const kindOf = (record: CanvasRecord): NativeItemKind | undefined => {
  if (record.typeName !== "shape") return undefined;
  if (record.type === "image" || record.type === "video" || record.type === "page" || record.type === "motion") return record.type;
  if (record.type === "text" && obj(obj(obj(record.meta).unframed).result).medium === "text") return "text";
  return undefined;
};

export const nativeItemsOf = (records: ReadonlyArray<CanvasRecord>, sources: ItemSources): NativeItem[] => {
  const byId = new Map(records.map((record) => [record.id, record]));
  const items: NativeItem[] = [];
  for (const record of records) {
    const kind = kindOf(record);
    if (kind === undefined) continue;
    const props = obj(record.props);
    const cost = obj(obj(obj(record.meta).unframed).result).cost;
    const base = {
      id: record.id,
      kind,
      createdAt: sources.firstSeen.get(record.id) ?? null,
      cost: typeof cost === "number" && Number.isFinite(cost) ? cost : null,
      chats: [...(sources.chatsByShape.get(record.id) ?? [])],
    };
    if (kind === "image" || kind === "video") {
      const assetId = props.assetId;
      const media = mediaSource(typeof assetId === "string" ? byId.get(assetId) : undefined);
      const file = media.file;
      if (file === undefined && media.url === undefined) continue;
      items.push({ ...base, title: file ?? media.url ?? "", url: file !== undefined ? sources.fileUrl(file) : (media.url ?? null), still: null, text: null, dials: null });
    } else if (kind === "text") {
      const text = plainText(props.richText);
      const firstLine = text.split("\n").find((line) => line.trim() !== "")?.trim() ?? "";
      items.push({ ...base, title: firstLine.slice(0, TEXT_TITLE_MAX), url: null, still: null, text, dials: null });
    } else {
      const file = typeof props.file === "string" && props.file !== "" ? props.file : undefined;
      if (file === undefined) continue;
      const dials = obj(props.dials);
      items.push({ ...base, title: artifactTitle(props), url: sources.previewUrl(file), still: sources.stillUrl(file), text: null, dials: Object.keys(dials).length === 0 ? null : dials });
    }
  }
  return items.sort((a, b) => {
    if (a.createdAt !== b.createdAt) {
      if (a.createdAt === null) return 1;
      if (b.createdAt === null) return -1;
      return a.createdAt < b.createdAt ? 1 : -1;
    }
    return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
  });
};

export const chatsByShapeOf = (chats: ReadonlyArray<{ readonly id: string; readonly tags: ReadonlyArray<string> }>): Map<string, string[]> => {
  const map = new Map<string, string[]>();
  for (const chat of chats) {
    for (const tag of chat.tags) {
      if (!tag.startsWith("shape:")) continue;
      map.set(tag, [...(map.get(tag) ?? []), chat.id]);
    }
  }
  return map;
};
