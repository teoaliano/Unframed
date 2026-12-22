import { labelLevel } from "@unframed/domain";
import { react, type Editor, type TLShapeId } from "tldraw";

export const installLabelLevel = (editor: Editor): (() => void) =>
  react("label level", () => {
    const level = labelLevel(editor.getZoomLevel());
    const container = editor.getContainer();
    if (container.dataset.labelLevel !== level) container.dataset.labelLevel = level;
  });

export const installLabelActivity = (editor: Editor): (() => void) => {
  let marked = new Set<TLShapeId>();
  const element = (id: TLShapeId) => editor.getContainer().querySelector(`.tl-shape[data-shape-id="${CSS.escape(id)}"]`);
  const apply = (active: Set<TLShapeId>) => {
    for (const id of marked) if (!active.has(id)) element(id)?.removeAttribute("data-label-active");
    for (const id of active) element(id)?.setAttribute("data-label-active", "true");
    marked = active;
  };
  return react("label activity", () => {
    const active = new Set(editor.getSelectedShapeIds());
    const hovered = editor.getHoveredShapeId();
    if (hovered) active.add(hovered);
    apply(active);
    editor.timers.requestAnimationFrame(() => apply(active));
  });
};
