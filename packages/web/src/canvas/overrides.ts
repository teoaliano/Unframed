import { SCREEN_GAP } from "@unframed/domain";
import type { TLUiActionItem, TLUiOverrides, TLUiToolItem } from "tldraw";
import { addShape, type AddKind } from "./addShapes.ts";
import { ungroup, wrapSelection } from "./groups.ts";
import { COMMENT_TOOL, commentsUi } from "../comments/state.ts";
import { canvasDocOf } from "./doc.ts";

const ADD_KEYS: ReadonlyArray<readonly [AddKind, string]> = [
  ["image", "i"],
  ["video", "u"],
  ["page", "shift+p"],
  ["motion", "shift+m"],
];

const LEGACY_SHIFT_MARK = /^!/;

const bindings = (kbd: string | undefined): string[] =>
  (kbd ?? "")
    .split(",")
    .map((binding) => binding.trim().toLowerCase().replace(LEGACY_SHIFT_MARK, "shift+"))
    .filter((binding) => binding !== "");

const bindingFor = (wanted: string, taken: ReadonlySet<string>): string | undefined => {
  if (!taken.has(wanted)) return wanted;
  const shifted = `shift+${wanted.replace(/^shift\+/, "")}`;
  return taken.has(shifted) ? undefined : shifted;
};

let actionKeys = new Set<string>();

export const overrides: TLUiOverrides = {
  translations: { en: { "tool.text": "Prompt", "tool.frame": "Group", "tool.comments": "Comment", "action.toggle-comments": "Show or hide comments" } },
  actions(editor, actions) {
    const redo = actions.redo;
    if (redo) redo.kbd = "cmd+shift+z,ctrl+shift+z,cmd+y,ctrl+y";
    const undo = actions.undo;
    if (undo) actions.undo = { ...undo, onSelect: (source) => (editor.getCanUndo() || !canvasDocOf(editor.store)?.undoOwn() ? undo.onSelect(source) : undefined) };
    if (redo) actions.redo = { ...redo, onSelect: (source) => (editor.getCanRedo() || !canvasDocOf(editor.store)?.redoOwn() ? redo.onSelect(source) : undefined) };
    const replace = (id: string, onSelect: TLUiActionItem["onSelect"]) => {
      const action = actions[id];
      if (action) actions[id] = { ...action, onSelect };
    };
    const group = () => {
      if (editor.getEditingShapeId() || !editor.isIn("select")) return;
      wrapSelection(editor);
    };
    const ungroupSelection = () => {
      if (editor.getEditingShapeId() || !editor.isIn("select")) return;
      ungroup(editor, editor.getSelectedShapeIds());
    };
    replace("group", group);
    replace("frame-selection", group);
    replace("ungroup", ungroupSelection);
    replace("remove-frame", ungroupSelection);
    const duplicate = actions.duplicate;
    if (duplicate)
      actions.duplicate = {
        ...duplicate,
        onSelect: (source) => {
          const ids = editor.getSelectedShapeIds();
          const bounds = editor.getSelectionPageBounds();
          if (bounds === null || !ids.every((id) => editor.getShape(id)?.type === "screen") || !editor.isIn("select.idle") || editor.getInstanceState().duplicateProps || editor.getCameraOptions().isLocked) return duplicate.onSelect(source);
          editor.markHistoryStoppingPoint("duplicate shapes");
          editor.duplicateShapes(ids, { x: bounds.width + SCREEN_GAP, y: 0 });
        },
      };
    const used = new Set(Object.values(actions).flatMap((action) => bindings(action.kbd)));
    if (!used.has("shift+c")) {
      actions["toggle-comments"] = {
        id: "toggle-comments",
        label: "action.toggle-comments" as NonNullable<TLUiActionItem["label"]>,
        kbd: "shift+c",
        onSelect: () => {
          const ui = commentsUi(editor);
          ui.hidden.set(!ui.hidden.get());
        },
      };
    }
    actionKeys = new Set(Object.values(actions).flatMap((action) => bindings(action.kbd)));
    return actions;
  },
  tools(editor, tools) {
    delete tools.asset;
    const taken = new Set([...actionKeys, ...Object.values(tools).flatMap((tool) => bindings(tool.kbd))]);
    const commentKbd = bindingFor("c", taken);
    tools[COMMENT_TOOL] = {
      id: COMMENT_TOOL,
      label: "tool.comments" as TLUiToolItem["label"],
      icon: "comment",
      ...(commentKbd === undefined ? {} : { kbd: commentKbd }),
      onSelect: () => {
        if (editor.getEditingShapeId()) editor.complete();
        editor.setCurrentTool(COMMENT_TOOL);
      },
    };
    if (commentKbd !== undefined) taken.add(commentKbd);
    for (const [kind, key] of ADD_KEYS) {
      const id = `unframed-add-${kind}`;
      const kbd = bindingFor(key, taken);
      if (kbd === undefined) continue;
      const item: TLUiToolItem = {
        id,
        label: id,
        icon: "plus",
        kbd,
        onSelect: () => {
          if (editor.getEditingShapeId()) return;
          addShape(editor, kind, { at: editor.inputs.getCurrentPagePoint() });
        },
      };
      tools[id] = item;
    }
    return tools;
  },
};
