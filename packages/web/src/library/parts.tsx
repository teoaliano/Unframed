import type { LibraryEntry } from "@unframed/domain";
import { AudioLines, Cable, Group, Image, Package, Palette, SquarePlay, Type, UserRound, Workflow, type LucideIcon } from "lucide-react";
import { useState, type ReactNode } from "react";
import {
  AlertDialog,
  AlertDialogClose,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogPopup,
  AlertDialogTitle,
} from "~/components/ui/alert-dialog";
import { Badge } from "~/components/ui/badge";
import { Button } from "~/components/ui/button";
import { labelHue, type Hue } from "../chrome/hue.ts";
import { useEngine } from "../context.ts";
import { showError } from "../toasts.tsx";
import { libraryChanged } from "./entries.ts";

const DELETE_FAILED_MESSAGE = "Could not delete that preset. Is the local server running?";

export const CHIPS: Record<string, { readonly label: string; readonly Icon: LucideIcon; readonly hue: Hue }> = {
  recipe: { label: "Recipe", Icon: Workflow, hue: "purple" },
  group: { label: "Group", Icon: Group, hue: "blue" },
  flow: { label: "Flow", Icon: Cable, hue: "cyan" },
  image: { label: "Image", Icon: Image, hue: "teal" },
  video: { label: "Video", Icon: SquarePlay, hue: "orange" },
  text: { label: "Text", Icon: Type, hue: "cyan" },
  audio: { label: "Audio", Icon: AudioLines, hue: "yellow" },
  user: { label: "Custom", Icon: UserRound, hue: "green" },
  system: { label: "System", Icon: Package, hue: "pink" },
  kit: { label: "Kit", Icon: Palette, hue: "amber" },
};

export const Chip = ({ kind, size }: { readonly kind: string; readonly size?: "sm" }) => {
  const chip = CHIPS[kind]!;
  return (
    <Badge variant="label" data-chip={kind} style={labelHue(chip.hue)} {...(size === undefined ? {} : { size })}>
      <chip.Icon aria-hidden />
      {chip.label}
    </Badge>
  );
};

/** Asks before deleting one of your presets, then deletes it and has the library read again. */
export const usePresetDelete = (): readonly [(preset: LibraryEntry) => void, ReactNode] => {
  const engine = useEngine();
  const [deleting, setDeleting] = useState<LibraryEntry>();
  const [confirming, setConfirming] = useState(false);

  const ask = (preset: LibraryEntry) => {
    setDeleting(preset);
    setConfirming(true);
  };

  const confirm = async (preset: LibraryEntry) => {
    setConfirming(false);
    try {
      await engine.call("library.delete", { id: preset.id });
    } catch {
      showError(DELETE_FAILED_MESSAGE);
    }
    libraryChanged();
  };

  const dialog = (
    <AlertDialog open={confirming} onOpenChange={setConfirming}>
      <AlertDialogPopup className="max-w-(--library-dialog-confirm-width)">
        <AlertDialogHeader>
          <AlertDialogTitle>Delete preset?</AlertDialogTitle>
          <AlertDialogDescription>
            {deleting?.kind === "kit"
              ? `This removes “${deleting.name}” from your library. Projects that use it keep their copy. This can't be undone.`
              : `This removes “${deleting?.name}” from your library. Shapes already on the canvas are untouched. This can't be undone.`}
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogClose render={<Button variant="outline" />}>Cancel</AlertDialogClose>
          <Button variant="destructive" onClick={() => deleting && void confirm(deleting)}>
            Delete preset
          </Button>
        </AlertDialogFooter>
      </AlertDialogPopup>
    </AlertDialog>
  );
  return [ask, dialog];
};
