import { UnframedError } from "@unframed/contracts";
import type { LibraryEntry } from "@unframed/domain";
import { useEffect, useRef } from "react";
import { useEditor, useValue } from "tldraw";
import { useCanvasDoc } from "../canvas/doc.ts";
import { registerSlot } from "../chrome/slots.ts";
import { useCanvasProject, useEngine, useSettings } from "../context.ts";
import { showError } from "../toasts.tsx";
import { AddToLibraryDialog } from "./AddToLibraryDialog.tsx";
import { useLibraryKit } from "../kits/KitApply.tsx";
import { insertPreset } from "./insertPreset.ts";
import { LibraryDialog } from "./LibraryDialog.tsx";
import { LibraryPanel } from "./LibraryPanel.tsx";
import { captureSelection, libraryUi } from "./state.ts";

const messageOf = (error: unknown) => (error instanceof UnframedError || error instanceof Error ? error.message : String(error));

export const LibraryHost = () => {
  const editor = useEditor();
  const doc = useCanvasDoc();
  const engine = useEngine();
  const project = useCanvasProject();
  const settings = useSettings();
  const ui = useValue("library", () => libraryUi(editor).get(), [editor]);
  const [applyKit, replaceDialog] = useLibraryKit(doc);
  const adding = useRef<(entry: LibraryEntry) => void>(() => undefined);

  useEffect(() => {
    const openFull = () => libraryUi(editor).update((state) => ({ ...state, open: true, type: undefined }));
    const Panel = () => <LibraryPanel onAdd={(entry) => adding.current(entry)} onOpenFull={openFull} />;
    const stopPanel = registerSlot("libraryPanel", Panel);
    const stopHandler = registerSlot("addToLibrary", (target) => {
      const captured = captureSelection(target, project);
      if (captured) libraryUi(target).update((state) => ({ ...state, saving: captured }));
    });
    return () => {
      stopPanel();
      stopHandler();
    };
  }, [editor, project]);

  const add = (entry: LibraryEntry) => {
    libraryUi(editor).update((state) => ({ ...state, open: false }));
    if (entry.kind === "kit") {
      applyKit(entry);
      return;
    }
    insertPreset({ editor, engine, project, preset: entry, textModel: settings?.textModel }).catch((error: unknown) => showError(messageOf(error)));
  };
  adding.current = add;

  return (
    <>
      {ui.open && <LibraryDialog onClose={() => libraryUi(editor).update((state) => ({ ...state, open: false }))} onAdd={add} initialType={ui.type ?? "all"} />}
      {replaceDialog}
      {ui.saving && <AddToLibraryDialog captured={ui.saving} onClose={() => libraryUi(editor).update((state) => ({ ...state, saving: undefined }))} />}
    </>
  );
};
