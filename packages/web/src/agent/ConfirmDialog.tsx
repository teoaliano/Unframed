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
import { Spinner } from "~/components/ui/spinner";

export interface ConfirmAction {
  readonly label: string;
  readonly destructive?: boolean;
  readonly disabled?: boolean;
  readonly onClick: () => void;
}

export type ConfirmList = { readonly label: string; readonly items: ReadonlyArray<string> } | { readonly label: string; readonly pending: string };

const breakAfterSlashes = (text: string) =>
  text.split(/(\s+)/).map((word, index) =>
    word.includes("/") ? (
      <Fragment key={index}>
        {word.split(/(?<=\/)/).map((part, at) => (
          <span key={at} className="inline-block indent-0">
            {part}
          </span>
        ))}
      </Fragment>
    ) : (
      word
    ),
  );

const LIST_CLASS =
  "m-0 flex max-h-(--confirm-dialog-list-max-height) list-none flex-col gap-(--confirm-dialog-list-gap) overflow-y-auto rounded-lg border border-(--confirm-dialog-list-border) bg-(--confirm-dialog-list-surface) px-(--confirm-dialog-list-padding-x) py-(--confirm-dialog-list-padding-y) text-xs text-(--confirm-dialog-list-foreground)";

const ConfirmDialogList = ({ list }: { readonly list: ConfirmList }) =>
  "pending" in list ? (
    <ul aria-label={list.label} aria-busy="true" className={LIST_CLASS}>
      <li className="flex items-center gap-1.5 text-(--confirm-dialog-description)">
        <Spinner size="xs" aria-hidden role={undefined} />
        {list.pending}
      </li>
    </ul>
  ) : (
    <ul aria-label={list.label} tabIndex={0} className={LIST_CLASS}>
      {list.items.map((item) => (
        <li key={item} className="ps-(--confirm-dialog-list-item-indent) -indent-(--confirm-dialog-list-item-indent)">
          {breakAfterSlashes(item)}
        </li>
      ))}
    </ul>
  );

export const ConfirmDialog = ({
  open,
  onOpenChange,
  title,
  description,
  list,
  note,
  actions,
  pinnedTop = false,
}: {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly title: string;
  readonly description: string;
  readonly list?: ConfirmList;
  readonly note?: string;
  readonly actions: ReadonlyArray<ConfirmAction>;
  readonly pinnedTop?: boolean;
}) => (
  <AlertDialog open={open} onOpenChange={onOpenChange}>
    <AlertDialogPopup className="max-w-(--confirm-dialog-width)" viewportClassName={pinnedTop ? "grid-rows-[minmax(0,var(--confirm-dialog-pinned-top))_auto_1fr]" : undefined}>
      <AlertDialogHeader>
        <AlertDialogTitle>{title}</AlertDialogTitle>
        {list === undefined && note === undefined ? (
          <AlertDialogDescription className="wrap-anywhere">{breakAfterSlashes(description)}</AlertDialogDescription>
        ) : (
          <AlertDialogDescription render={<div />} className="flex flex-col gap-2 wrap-anywhere">
            <p className="m-0">{breakAfterSlashes(description)}</p>
            {list !== undefined && <ConfirmDialogList list={list} />}
            {note !== undefined && <p className="m-0">{breakAfterSlashes(note)}</p>}
          </AlertDialogDescription>
        )}
      </AlertDialogHeader>
      <AlertDialogFooter>
        <AlertDialogClose render={<Button variant="outline" />}>{actions.length === 0 ? "Close" : "Cancel"}</AlertDialogClose>
        {actions.map((action) => (
          <Button
            key={action.label}
            variant={action.destructive ? "destructive" : "default"}
            disabled={action.disabled}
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
