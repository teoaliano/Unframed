import { useEffect, useRef } from "react";
import { react, useEditor } from "tldraw";
import { useChatClient, useRailUi } from "../agent/store.ts";
import { artifactsOf } from "../artifacts/state.ts";
import { useCanvasProject, useEngine } from "../context.ts";
import { closeComposer, composerState } from "../generate/state.ts";

export const NativePanelRules = () => {
  const editor = useEditor();
  const ui = useRailUi(useChatClient(useEngine(), useCanvasProject()));
  const wasOpen = useRef(ui.open);
  useEffect(() => {
    const opened = ui.open && !wasOpen.current;
    wasOpen.current = ui.open;
    if (!opened) return;
    artifactsOf(editor).tuning.set(undefined);
    if (composerState(editor).get().mode === "generate") closeComposer(editor);
  }, [editor, ui.open]);
  useEffect(() => {
    let tuned = artifactsOf(editor).tuning.get();
    let mode = composerState(editor).get().mode;
    return react("one native panel at a time", () => {
      const nextTuned = artifactsOf(editor).tuning.get();
      const nextMode = composerState(editor).get().mode;
      if (nextTuned !== undefined && nextTuned !== tuned && nextMode === "generate") closeComposer(editor);
      else if (nextMode === "generate" && mode !== "generate" && nextTuned !== undefined) artifactsOf(editor).tuning.set(undefined);
      tuned = nextTuned;
      mode = nextMode;
    });
  }, [editor]);
  return null;
};
