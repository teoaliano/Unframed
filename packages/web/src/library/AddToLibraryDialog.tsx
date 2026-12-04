import { droppedWiresNote, PRESET_EMPTY_NAME_MESSAGE, presetFromSelection } from "@unframed/domain";
import { useRef, useState } from "react";
import { Button } from "~/components/ui/button";
import { Dialog, DialogClose, DialogDescription, DialogFooter, DialogHeader, DialogPanel, DialogPopup, DialogTitle } from "~/components/ui/dialog";
import { Input } from "~/components/ui/input";
import { useEngine } from "../context.ts";
import { showNotice } from "../toasts.tsx";
import { libraryChanged } from "./entries.ts";
import type { Captured } from "./state.ts";

export const SAVE_FAILED_MESSAGE = "Could not save. Is the local server running?";

const fieldLabelClass = "grid gap-1.5";
const fieldNameClass = "text-xs font-medium text-(--add-to-library-dialog-label)";

/** `N shape(s), saved as you have them now.`, naming the recipe when the group has one. */
export const saveSubtitle = (captured: Pick<Captured, "members" | "recipe" | "flow">): string =>
  captured.flow !== undefined
    ? `A flow of ${captured.flow.nodes} ${captured.flow.nodes === 1 ? "node" : "nodes"} and the shapes and wires between them, with no results.`
    : `${captured.members} ${captured.members === 1 ? "shape" : "shapes"}${captured.recipe ? " and its recipe" : ""}, saved as you have them now.`;

/**
 * "Add to library": a name and a description; the rest is read from the selection captured
 * when the menu item was clicked.
 */
export const AddToLibraryDialog = ({ captured, onClose }: { readonly captured: Captured; readonly onClose: () => void }) => {
  const engine = useEngine();
  const [name, setName] = useState("");
  const [summary, setSummary] = useState("");
  const [problem, setProblem] = useState<string>();
  const [busy, setBusy] = useState(false);
  const nameField = useRef<HTMLInputElement>(null);

  const save = async () => {
    if (busy) return;
    const trimmed = name.trim();
    if (trimmed === "") return setProblem(PRESET_EMPTY_NAME_MESSAGE);
    const made = presetFromSelection(captured, { name: trimmed });
    if (!made.ok) return setProblem(made.error);
    setBusy(true);
    setProblem(undefined);
    try {
      if (captured.flow !== undefined) {
        const saved = await engine.call("flow.save", { project: captured.project, shapeIds: [...captured.flow.ids], name: trimmed, summary: summary.trim() });
        const note = droppedWiresNote(saved.droppedWires);
        if (note !== undefined) showNotice(note, "info");
        else showNotice(`Saved “${trimmed}” to your library.`, "info");
        libraryChanged();
        onClose();
        return;
      }
      await engine.call("library.save", { name: trimmed, summary: summary.trim(), content: made.content });
      showNotice(`Saved “${trimmed}” to your library.`, "info");
      libraryChanged();
      onClose();
    } catch {
      setProblem(SAVE_FAILED_MESSAGE);
      setBusy(false);
    }
  };

  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      {/* The popup is the form, so its header, panel and footer stay the popup's own column. */}
      <DialogPopup
        data-testid="add-to-library"
        className="max-w-(--add-to-library-dialog-width)"
        initialFocus={nameField}
        render={
          <form
            onSubmit={(event) => {
              event.preventDefault();
              void save();
            }}
          />
        }
      >
        <DialogHeader>
          <DialogTitle>Add to library</DialogTitle>
          <DialogDescription>{saveSubtitle(captured)}</DialogDescription>
        </DialogHeader>
        <DialogPanel>
          <label className={fieldLabelClass}>
            <span className={fieldNameClass}>Name</span>
            <Input
              ref={nameField}
              placeholder="e.g. Portrait retouch"
              value={name}
              aria-invalid={problem !== undefined || undefined}
              onChange={(event) => {
                setName(event.target.value);
                setProblem(undefined);
              }}
            />
          </label>
          {problem !== undefined && (
            <p role="alert" className="m-0 text-sm text-(--add-to-library-dialog-error-foreground)">
              {problem}
            </p>
          )}
          <label className={fieldLabelClass}>
            <span className={fieldNameClass}>Description</span>
            <Input placeholder="What it does, in a line" value={summary} onChange={(event) => setSummary(event.target.value)} />
          </label>
        </DialogPanel>
        <DialogFooter>
          <DialogClose render={<Button variant="outline" />}>Cancel</DialogClose>
          <Button type="submit" disabled={busy}>
            Save
          </Button>
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
};
