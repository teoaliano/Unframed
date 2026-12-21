import { Fragment } from "react";
import {
  AlertDialog,
  AlertDialogClose,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogPopup,
  AlertDialogTitle,
} from "~/components/ui/alert-dialog";
import { Button } from "~/components/ui/button";

export interface ConfirmAction {
  readonly label: string;
  readonly destructive?: boolean;
  readonly onClick: () => void;
}

const breakAfterSlashes = (text: string) =>
  text.split(/(\s+)/).map((word, index) =>
    word.includes("/") ? (
      <Fragment key={index}>
        {word.split(/(?<=\/)/).map((part, at) => (
          <span key={at} className="inline-block">
            {part}
          </span>
        ))}
      </Fragment>
    ) : (
      word
    ),
  );

/** A question the rail asks before something it cannot take back: the kit's alert dialog, Cancel, then the actions. */
export const ConfirmDialog = ({
  open,
  onOpenChange,
  title,
  description,
  actions,
}: {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly title: string;
  readonly description: string;
  readonly actions: ReadonlyArray<ConfirmAction>;
}) => (
  <AlertDialog open={open} onOpenChange={onOpenChange}>
    <AlertDialogPopup className="max-w-(--confirm-dialog-width)">
      <AlertDialogHeader>
        <AlertDialogTitle>{title}</AlertDialogTitle>
        <AlertDialogDescription className="wrap-anywhere">{breakAfterSlashes(description)}</AlertDialogDescription>
      </AlertDialogHeader>
      <AlertDialogFooter>
        <AlertDialogClose render={<Button variant="outline" />}>Cancel</AlertDialogClose>
        {actions.map((action) => (
          <Button
            key={action.label}
            variant={action.destructive ? "destructive" : "default"}
            onClick={() => {
              onOpenChange(false);
              action.onClick();
            }}
          >
            {action.label}
          </Button>
        ))}
      </AlertDialogFooter>
    </AlertDialogPopup>
  </AlertDialog>
);
