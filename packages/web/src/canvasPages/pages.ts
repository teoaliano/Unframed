import {
  canDeleteCanvasPage,
  canvasPageCopyName,
  canvasPageLanding,
  isCanvasPageOpenable,
  newCanvasPageName,
  planCanvasPageRename,
  type CanvasPageEntry,
} from "@unframed/domain";
import { useEffect } from "react";
import { getIndexBetween, PageRecordType, react, useValue, type Editor, type TLPage, type TLPageId } from "tldraw";

const entries = (editor: Editor): CanvasPageEntry[] => editor.getPages().map(({ id, name }) => ({ id, name }));

const indexAfter = (editor: Editor, id: TLPageId) => {
  const pages = editor.getPages();
  const at = pages.findIndex((page) => page.id === id);
  return getIndexBetween(pages[at]!.index, pages[at + 1]?.index);
};

const indexBefore = (editor: Editor, id: TLPageId) => {
  const pages = editor.getPages();
  const at = pages.findIndex((page) => page.id === id);
  return getIndexBetween(pages[at - 1]?.index, pages[at]!.index);
};

const putPage = (editor: Editor, name: string, index: TLPage["index"]): TLPageId | undefined => {
  if (editor.getPages().length >= editor.options.maxPages) return undefined;
  const id = PageRecordType.createId();
  editor.store.put([PageRecordType.create({ id, name, index, meta: {} })]);
  return id;
};

const leave = (editor: Editor, id: TLPageId) => {
  const landing = canvasPageLanding(entries(editor), id) as TLPageId | undefined;
  const target = landing ?? putPage(editor, newCanvasPageName(entries(editor).map((page) => page.name)), indexAfter(editor, id));
  if (target !== undefined) editor.setCurrentPage(target);
};

export const useCanvasPages = (editor: Editor): ReadonlyArray<TLPage> => useValue("canvas pages", () => editor.getPages(), [editor]);

export const useCurrentCanvasPage = (editor: Editor): TLPageId => useValue("current canvas page", () => editor.getCurrentPageId(), [editor]);

export const canvasPageHasShapes = (editor: Editor, id: TLPageId): boolean => editor.getSortedChildIdsForParent(id).length > 0;

export const openCanvasPage = (editor: Editor, id: TLPageId): void => {
  const page = editor.getPage(id);
  if (!page || !isCanvasPageOpenable(page.name) || editor.getCurrentPageId() === id) return;
  editor.setCurrentPage(id);
};

export const addCanvasPage = (editor: Editor): TLPageId | undefined => {
  const pages = editor.getPages();
  editor.markHistoryStoppingPoint("add page");
  let id: TLPageId | undefined;
  editor.run(() => {
    id = putPage(editor, newCanvasPageName(pages.map((page) => page.name)), getIndexBetween(pages.at(-1)?.index, undefined));
    if (id !== undefined) editor.setCurrentPage(id);
  });
  return id;
};

export const renameCanvasPage = (editor: Editor, id: TLPageId, typed: string): void => {
  const page = editor.getPage(id);
  if (!page) return;
  const plan = planCanvasPageRename(page.name, typed, canvasPageHasShapes(editor, id));
  if (plan.kind === "none") return;
  editor.markHistoryStoppingPoint("rename page");
  editor.run(() => {
    if (plan.kind === "insert-above") {
      putPage(editor, plan.name, indexBefore(editor, id));
      return;
    }
    editor.updatePage({ id, name: plan.name });
    if (editor.getCurrentPageId() === id && !isCanvasPageOpenable(plan.name)) leave(editor, id);
  });
};

export const duplicateCanvasPage = (editor: Editor, id: TLPageId): void => {
  const page = editor.getPage(id);
  if (!page || editor.getPages().length >= editor.options.maxPages) return;
  const names = entries(editor).map((each) => each.name);
  editor.markHistoryStoppingPoint("duplicate page");
  editor.run(() => {
    if (!isCanvasPageOpenable(page.name)) {
      putPage(editor, page.name, indexAfter(editor, id));
      return;
    }
    const copy = PageRecordType.createId();
    editor.duplicatePage(id, copy);
    editor.updatePage({ id: copy, name: canvasPageCopyName(page.name, names) });
  });
};

export const canDeleteCanvasPageIn = (editor: Editor, id: TLPageId): boolean => canDeleteCanvasPage(entries(editor), id);

export const deleteCanvasPage = (editor: Editor, id: TLPageId): void => {
  if (!canDeleteCanvasPageIn(editor, id)) return;
  editor.markHistoryStoppingPoint("delete page");
  editor.run(() => {
    if (editor.getCurrentPageId() === id) leave(editor, id);
    editor.deletePage(id);
  });
};

export const useOpenablePageGuard = (editor: Editor, on: boolean): void => {
  useEffect(() => {
    if (!on) return;
    return react("openable page guard", () => {
      const page = editor.getCurrentPage();
      if (isCanvasPageOpenable(page.name)) return;
      queueMicrotask(() => {
        const current = editor.getCurrentPage();
        if (!isCanvasPageOpenable(current.name)) editor.run(() => leave(editor, current.id), { history: "ignore" });
      });
    });
  }, [editor, on]);
};
