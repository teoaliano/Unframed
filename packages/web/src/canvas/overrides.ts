import { SCREEN_GAP } from "@unframed/domain";
import { Box, type TLUiActionItem, type TLUiOverrides, type TLUiToolItem } from "tldraw";
import { addShape, type AddKind } from "./addShapes.ts";
import { ungroup, wrapSelection } from "./groups.ts";
import { COMMENT_TOOL, commentsUi } from "../comments/state.ts";
import { canvasDocOf } from "./doc.ts";

/** Unframed's add-at-pointer keys, as tldraw spells them. */
const ADD_KEYS: ReadonlyArray<readonly [AddKind, string]> = [
  ["image", "i"],
  ["video", "u"],
  ["page", "shift+p"],
  ["motion", "shift+m"],
];

/** Every single binding in a tldraw kbd string, normalised: `!` is tldraw's old spelling of shift. */
const bindings = (kbd: string | undefined): string[] =>
  (kbd ?? "")
    .split(",")
    .map((binding) => binding.trim().toLowerCase().replace(/^!/, "shift+"))
    .filter((binding) => binding !== "");

/**
 * A key tldraw already uses stays tldraw's; Unframed's binding moves to Shift plus the same
 * letter, or goes unbound when tldraw holds that too.
 */
const unframedBinding = (wanted: string, taken: ReadonlySet<string>): string | undefined => {
  if (!taken.has(wanted)) return wanted;
  const shifted = `shift+${wanted.replace(/^shift\+/, "")}`;
  return taken.has(shifted) ? undefined : shifted;
};

let actionKeys = new Set<string>();

/**
 * Unframed's changes to tldraw's actions and tools: extra redo keys, the add-at-pointer
 * keys, and Unframed's group in place of tldraw's. Every tldraw action that would group or
 * frame the selection wraps it in an Unframed group instead, and every one that would
 * ungroup or remove a frame ungroups, so tldraw's own group shape is never made.
 */
export const overrides: TLUiOverrides = {
  // tldraw's text is Unframed's prompt and its frame is Unframed's group, everywhere they are named.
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
          const screens = ids.length > 0 && ids.every((id) => editor.getShape(id)?.type === "screen");
          if (!screens || !editor.isIn("select.idle") || editor.getInstanceState().duplicateProps || editor.getCameraOptions().isLocked) return duplicate.onSelect(source);
          const bounds = Box.Common(ids.flatMap((id) => editor.getShapePageBounds(id) ?? []));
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
  // tldraw works out its actions before its tools, so both sets of keys are known here.
  tools(editor, tools) {
    // No Media tool (and no Cmd+U): Image and Video from Add, drop and paste bring files in.
    delete tools.asset;
    const taken = new Set([...actionKeys, ...Object.values(tools).flatMap((tool) => bindings(tool.kbd))]);
    const commentKbd = unframedBinding("c", taken);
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
      const kbd = unframedBinding(key, taken);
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
