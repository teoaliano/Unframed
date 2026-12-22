import { planRename, readRef, rewriteRichTextTokens } from "@unframed/domain";
import { atom, type Atom, type Editor, type TLShape, type TLShapeId, type TLShapePartial, type TLTextShape } from "tldraw";
import { canvasShapes } from "../generate/facts.ts";

const renaming = new WeakMap<Editor, Atom<TLShapeId | undefined>>();

export const renamingShape = (editor: Editor): Atom<TLShapeId | undefined> => {
  let value = renaming.get(editor);
  if (!value) {
    value = atom<TLShapeId | undefined>("renaming shape", undefined);
    renaming.set(editor, value);
  }
  return value;
};

export const canRename = (shape: TLShape | undefined): shape is TLShape => shape !== undefined && readRef(shape) !== undefined;

export const startRename = (editor: Editor, id: TLShapeId): void => {
  if (!canRename(editor.getShape(id))) return;
  editor.select(id);
  renamingShape(editor).set(id);
};

export const stopRename = (editor: Editor): void => {
  renamingShape(editor).set(undefined);
  editor.focus();
};

export const renameShape = (editor: Editor, id: TLShapeId, typed: string): boolean => {
  const shape = editor.getShape(id);
  const plan = shape ? planRename(canvasShapes(editor), id, typed) : undefined;
  if (!shape || !plan) return false;
  const ids = { [plan.from]: plan.to };
  editor.markHistoryStoppingPoint("rename");
  editor.run(() => {
    if (shape.type === "frame") editor.updateShape({ id, type: "frame", props: { name: plan.to } });
    else
      editor.updateShape({
        id,
        type: shape.type,
        meta: { ...shape.meta, ref: plan.to },
        ...(plan.title === undefined ? {} : { props: { title: plan.title } }),
      } as TLShapePartial);
    for (const rewrite of plan.rewrites) {
      const prompt = editor.getShape<TLTextShape>(rewrite.id as TLShapeId);
      if (prompt?.type !== "text") continue;
      editor.updateShape<TLTextShape>({ id: prompt.id, type: "text", props: { richText: rewriteRichTextTokens(prompt.props.richText, ids) } });
    }
  });
  return true;
};

const pressed = new WeakMap<Editor, { readonly id: TLShapeId; readonly button: number; readonly at: number }>();

export const pressLabel = (editor: Editor, id: TLShapeId, button: number): boolean => {
  const last = pressed.get(editor);
  const now = performance.now();
  const second = button === 0 && last?.id === id && last.button === 0 && now - last.at < editor.options.doubleClickDurationMs;
  pressed.set(editor, second ? { id, button: -1, at: now } : { id, button, at: now });
  return second;
};

export const labelJustRightClicked = (editor: Editor): TLShapeId | undefined => {
  const last = pressed.get(editor);
  return last?.button === 2 && performance.now() - last.at < editor.options.doubleClickDurationMs ? last.id : undefined;
};

const typingSomewhere = (): boolean => {
  const active = document.activeElement;
  return active instanceof HTMLElement && active.closest("input, textarea, select, [contenteditable='true']") !== null;
};

export const installRename = (editor: Editor): (() => void) => {
  const onKeyDown = (event: KeyboardEvent) => {
    if (event.key !== "F2" || event.metaKey || event.ctrlKey || event.altKey || typingSomewhere()) return;
    if (editor.getEditingShapeId() !== null || !editor.isIn("select.idle")) return;
    const only = editor.getOnlySelectedShape();
    if (!canRename(only ?? undefined)) return;
    event.preventDefault();
    startRename(editor, only!.id);
  };
  const holdKeys = (event: KeyboardEvent) => {
    if (renamingShape(editor).get() === undefined || typingSomewhere()) return;
    event.preventDefault();
    event.stopImmediatePropagation();
    if (event.key === "Escape") stopRename(editor);
  };
  window.addEventListener("keydown", onKeyDown);
  window.addEventListener("keydown", holdKeys, true);
  return () => {
    window.removeEventListener("keydown", onKeyDown);
    window.removeEventListener("keydown", holdKeys, true);
    renamingShape(editor).set(undefined);
  };
};
