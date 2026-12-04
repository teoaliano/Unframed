import type { AppKit, KitRef } from "@unframed/contracts";
import { kitCore } from "./core.ts";
import { EASE_CSS } from "./easings.ts";
import { installTokens } from "./output.ts";
import type { Kit } from "./types.ts";

export const NO_KIT = "none";

export interface DocumentKits {
  readonly defaultKit: string | null;
  readonly kits: Readonly<Record<string, AppKit>>;
}

export type ShapeKit = KitRef | { readonly id: null };

interface RecordLike {
  readonly typeName?: string;
  readonly type?: string;
  readonly id?: unknown;
  readonly meta?: unknown;
}

const unframedOf = (record: RecordLike | undefined): Record<string, unknown> => {
  const meta = record?.meta as { unframed?: unknown } | undefined;
  return typeof meta?.unframed === "object" && meta.unframed !== null ? (meta.unframed as Record<string, unknown>) : {};
};

export const documentKits = (records: ReadonlyArray<RecordLike>): DocumentKits | null => {
  const unframed = unframedOf(records.find((record) => record.typeName === "document"));
  if (!("defaultKit" in unframed) && !("kits" in unframed)) return null;
  const defaultKit = (unframed.defaultKit as { id?: unknown } | null | undefined)?.id;
  const kits = typeof unframed.kits === "object" && unframed.kits !== null ? (unframed.kits as Record<string, AppKit>) : {};
  return { defaultKit: typeof defaultKit === "string" ? defaultKit : null, kits };
};

export const withDocumentKits = (meta: unknown, kits: DocumentKits): Record<string, unknown> => {
  const current = typeof meta === "object" && meta !== null ? (meta as Record<string, unknown>) : {};
  const unframed = typeof current.unframed === "object" && current.unframed !== null ? (current.unframed as Record<string, unknown>) : {};
  return { ...current, unframed: { ...unframed, defaultKit: kits.defaultKit === null ? null : { id: kits.defaultKit }, kits: kits.kits } };
};

export const shapeKit = (shape: RecordLike | undefined): ShapeKit | undefined => {
  const kit = unframedOf(shape).kit as { id?: unknown; name?: unknown; version?: unknown } | null | undefined;
  if (kit === undefined || kit === null || typeof kit !== "object") return undefined;
  if (kit.id === null) return { id: null };
  if (typeof kit.id !== "string" || typeof kit.name !== "string" || typeof kit.version !== "number") return undefined;
  return { id: kit.id, name: kit.name, version: kit.version };
};

export const withShapeKit = (meta: unknown, kit: ShapeKit): Record<string, unknown> => {
  const current = typeof meta === "object" && meta !== null ? (meta as Record<string, unknown>) : {};
  const unframed = typeof current.unframed === "object" && current.unframed !== null ? (current.unframed as Record<string, unknown>) : {};
  return { ...current, unframed: { ...unframed, kit } };
};

export const shapeKitId = (kits: DocumentKits, shape: RecordLike | undefined): string | null => {
  const own = shapeKit(shape);
  if (own !== undefined && own.id === null) return null;
  if (own !== undefined && own.id !== null && kits.kits[own.id] !== undefined) return own.id;
  return kits.defaultKit !== null && kits.kits[kits.defaultKit] !== undefined ? kits.defaultKit : null;
};

export const asKit = (kit: Pick<AppKit, "name" | "modes" | "tokens" | "guidance">): Kit =>
  ({ format: 1, name: kit.name, modes: [...kit.modes], tokens: [...kit.tokens], ...(kit.guidance === undefined ? {} : { guidance: kit.guidance }) }) as Kit;

export const shapeKitOf = (kits: DocumentKits, shape: RecordLike | undefined): Kit | null => {
  const id = shapeKitId(kits, shape);
  return id === null ? null : asKit(kits.kits[id]!);
};

export const kitStampText = (kit: KitRef, exists: boolean): string => (exists ? `Kit: ${kit.name} v${kit.version}` : `Kit: ${kit.name} (deleted)`);

const TOKENS_TAG_PATTERN = /<script\b[^>]*\bsrc\s*=\s*["']?unframed-tokens\.js["']?[^>]*>/i;
const KIT_ATTRIBUTE = /\sdata-kit\s*=\s*("[^"]*"|'[^']*'|[^\s>]+)/i;

export const kitAttribute = (html: string): string | undefined => {
  const tag = TOKENS_TAG_PATTERN.exec(html)?.[0];
  const value = tag === undefined ? undefined : KIT_ATTRIBUTE.exec(tag)?.[1];
  return value === undefined ? undefined : value.replace(/^["']|["']$/g, "");
};

export const withKitAttribute = (html: string, id: string | null): string => {
  const match = TOKENS_TAG_PATTERN.exec(html);
  if (match === null) return html;
  const value = id ?? NO_KIT;
  const stripped = match[0].replace(KIT_ATTRIBUTE, "");
  const tag = stripped.replace(/\s*\/?>$/, (end) => ` data-kit="${value.replace(/"/g, "&quot;")}"${end.trim() === "/>" ? " />" : ">"}`);
  return `${html.slice(0, match.index)}${tag}${html.slice(match.index + match[0].length)}`;
};

export function pickScriptKit(win: { document: { currentScript?: { getAttribute(name: string): string | null } | null } }, kits: Record<string, Kit>, defaultKit: string | null): Kit | null {
  const tag = win.document.currentScript;
  const wanted = tag ? tag.getAttribute("data-kit") : null;
  if (wanted === "none") return null;
  if (wanted !== null && Object.prototype.hasOwnProperty.call(kits, wanted)) return kits[wanted]!;
  return defaultKit !== null && Object.prototype.hasOwnProperty.call(kits, defaultKit) ? kits[defaultKit]! : null;
}

const forScript = (kit: AppKit) => ({ format: 1, name: kit.name, modes: kit.modes, tokens: kit.tokens });

export const projectTokensScript = (kits: DocumentKits): string => {
  const table: Record<string, unknown> = {};
  for (const [id, kit] of Object.entries(kits.kits)) table[id] = forScript(kit);
  return [
    "/* unframed-tokens.js: generated by Unframed from the kits this project uses and rewritten whenever one changes. A page picks its kit with data-kit on this script's tag. Do not edit it here: changes are lost. */",
    `(${installTokens.toString()})(window, (${kitCore.toString()})(${JSON.stringify(EASE_CSS)}), (${pickScriptKit.toString()})(window, ${JSON.stringify(table)}, ${JSON.stringify(kits.defaultKit)}));`,
    "",
  ].join("\n");
};

export const kitUses = (records: ReadonlyArray<RecordLike>, kits: DocumentKits): Array<{ id: string; pages: number }> => {
  const counts = new Map<string, number>();
  for (const record of records) {
    if (record.typeName !== "shape" || (record.type !== "page" && record.type !== "motion")) continue;
    const id = shapeKitId(kits, record);
    if (id !== null) counts.set(id, (counts.get(id) ?? 0) + 1);
  }
  return [...counts.entries()].map(([id, pages]) => ({ id, pages }));
};
