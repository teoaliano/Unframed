export type CanvasPageKind = "page" | "divider" | "title";

export interface CanvasPageEntry {
  readonly id: string;
  readonly name: string;
}

export type CanvasPageRename =
  | { readonly kind: "none" }
  | { readonly kind: "rename"; readonly name: string }
  | { readonly kind: "insert-above"; readonly name: string };

export const CANVAS_PAGE_NAME_MAX = 80;
export const CANVAS_PAGE_DIVIDER = "---";

export const canvasPageKind = (name: string): CanvasPageKind => {
  const trimmed = name.trim();
  if (/^-{3,}$/.test(trimmed)) return "divider";
  if (trimmed.startsWith("#")) return "title";
  return "page";
};

export const canvasPageLabel = (name: string): string => {
  const trimmed = name.trim();
  const kind = canvasPageKind(trimmed);
  if (kind === "divider") return "";
  const text = kind === "title" ? trimmed.replace(/^#+\s*/, "") : trimmed;
  return text === "" ? "Untitled" : text;
};

export const isCanvasPageOpenable = (name: string): boolean => canvasPageKind(name) === "page";

const unused = (wanted: (n: number) => string, taken: ReadonlySet<string>, from: number): string => {
  for (let n = from; ; n += 1) if (!taken.has(wanted(n))) return wanted(n);
};

export const newCanvasPageName = (names: ReadonlyArray<string>): string => {
  const taken = new Set(names.map((name) => name.trim()));
  return unused((n) => `Page ${n}`, taken, names.filter(isCanvasPageOpenable).length + 1);
};

export const canvasPageCopyName = (name: string, names: ReadonlyArray<string>): string => {
  if (!isCanvasPageOpenable(name)) return name.trim();
  const base = name.trim();
  const taken = new Set(names.map((each) => each.trim()));
  if (!taken.has(`${base} copy`)) return `${base} copy`;
  return unused((n) => `${base} copy ${n}`, taken, 2);
};

export const planCanvasPageRename = (current: string, typed: string, hasShapes: boolean): CanvasPageRename => {
  const name = typed.trim().slice(0, CANVAS_PAGE_NAME_MAX);
  if (name === "" || name === current.trim()) return { kind: "none" };
  if (hasShapes && isCanvasPageOpenable(current) && !isCanvasPageOpenable(name)) return { kind: "insert-above", name };
  return { kind: "rename", name };
};

export const canvasPageLanding = (pages: ReadonlyArray<CanvasPageEntry>, leaving: string): string | undefined => {
  const at = pages.findIndex((page) => page.id === leaving);
  if (at === -1) return pages.find((page) => isCanvasPageOpenable(page.name))?.id;
  for (let step = 1; step < pages.length; step += 1) {
    for (const page of [pages[at - step], pages[at + step]]) if (page !== undefined && isCanvasPageOpenable(page.name)) return page.id;
  }
  return undefined;
};

export const canDeleteCanvasPage = (pages: ReadonlyArray<CanvasPageEntry>, id: string): boolean => {
  const page = pages.find((each) => each.id === id);
  if (page === undefined) return false;
  if (!isCanvasPageOpenable(page.name)) return true;
  return pages.some((each) => each.id !== id && isCanvasPageOpenable(each.name));
};

export interface PageRecordLike {
  readonly id: string;
  readonly typeName: string;
  readonly parentId?: string;
  readonly index?: string;
}

export const CANVAS_FIRST_PAGE = "page:page";

export const pageOfShapes = (records: ReadonlyArray<PageRecordLike>, ids: ReadonlyArray<string | undefined>): string => {
  const byId = new Map(records.map((record) => [record.id, record]));
  for (const id of ids) {
    const seen = new Set<string>();
    for (let record = id === undefined ? undefined : byId.get(id); record !== undefined && !seen.has(record.id); record = record.parentId === undefined ? undefined : byId.get(record.parentId)) {
      seen.add(record.id);
      if (record.typeName === "page") return record.id;
    }
  }
  const pages = records.filter((record) => record.typeName === "page" && isCanvasPageOpenable((record as { name?: string }).name ?? ""));
  return pages.sort((a, b) => ((a.index ?? "") < (b.index ?? "") ? -1 : 1))[0]?.id ?? records.find((record) => record.typeName === "page")?.id ?? CANVAS_FIRST_PAGE;
};
