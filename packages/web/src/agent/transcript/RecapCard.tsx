import { codeCheckpointOf, cutPath, PATH_ELLIPSIS, recapRows, revertSkipLine, roomShapeId, shapeKind, type ChatActivity, type ChatTurn, type RecapRow, type RecapShape, generationRecapLine, generationSpendOf } from "@unframed/domain";
import type { CodeChange } from "@unframed/contracts";
import type { PathCut } from "@unframed/domain";
import { Crosshair, ExternalLink, FileCode, FileDiff, Shapes, Undo2 } from "lucide-react";
import { memo, useLayoutEffect, useMemo, useRef, useState } from "react";
import { useValue, type TLShapeId } from "tldraw";
import type { CanvasReader } from "../../canvas/reader.ts";
import { Button } from "~/components/ui/button";
import { Tip } from "../../chrome/ui.tsx";
import { KIND_ICONS } from "../composer/chips.tsx";
import { Chevron, Disclosure } from "./WorkLog.tsx";
import { noteRender } from "../../fps/renders.ts";

const text = (value: unknown): string | undefined => (typeof value === "string" ? value : undefined);

const useRecapRows = (editor: CanvasReader | null, activities: ReadonlyArray<ChatActivity>, files: ChatTurn["files"]): RecapRow[] => {
  const ids = useMemo(() => recapRows(activities, files ?? [], []).map((row) => row.shapeId), [activities, files]);
  const key = useValue(
    "recap shapes",
    () =>
      JSON.stringify(
        ids.flatMap((id): RecapShape[] => {
          const shape = editor?.getShape(roomShapeId(id) as TLShapeId);
          if (!shape) return [];
          const props = shape.props as Record<string, unknown>;
          const ref = text((shape.meta as Record<string, unknown>).ref);
          const title = shape.type === "node" ? `Node${ref === undefined ? "" : ` @${ref}`}` : shape.type === "wire" ? `Wire, ${String(props.role)}` : text(props.title);
          const fileName = text(props.fileName);
          return [{ id: shape.id, kind: shapeKind(shape.type), ...(title !== undefined ? { title } : {}), ...(fileName !== undefined ? { fileName } : {}) }];
        }),
      ),
    [editor, ids],
  );
  // A shape deleted while the card is on screen keeps the label it had.
  const seen = useRef(new Map<string, string>());
  return useMemo(
    () =>
      recapRows(activities, files ?? [], JSON.parse(key) as RecapShape[]).map((row) => {
        if (!row.deleted) seen.current.set(row.shapeId, row.label);
        const label = row.deleted ? seen.current.get(row.shapeId) : undefined;
        return label === undefined ? row : { ...row, label };
      }),
    [activities, files, key],
  );
};

const changeTag = (file: CodeChange): string => {
  const change = file.change === "added" ? "new" : file.change === "deleted" ? "deleted" : "";
  return file.repository === true ? (change === "" ? "repository" : `${change} repository`) : change;
};

const widths = new Map<string, number>();

let context: CanvasRenderingContext2D | null | undefined;

const textWidth = (font: string) => (text: string): number => {
  const key = `${font}\n${text}`;
  const known = widths.get(key);
  if (known !== undefined) return known;
  context ??= document.createElement("canvas").getContext("2d");
  if (!context) return 0;
  if (widths.size > 4000) widths.clear();
  context.font = font;
  const width = context.measureText(text).width;
  widths.set(key, width);
  return width;
};

const watched = new Map<Element, (width: number) => void>();

let observer: ResizeObserver | undefined;

const watchWidth = (element: Element, onWidth: (width: number) => void): (() => void) => {
  observer ??= new ResizeObserver((entries) => {
    for (const entry of entries) watched.get(entry.target)?.(entry.contentRect.width);
  });
  watched.set(element, onWidth);
  observer.observe(element);
  return () => {
    watched.delete(element);
    observer?.unobserve(element);
  };
};

const samePathCut = (a: PathCut, b: PathCut) => a.hidden === b.hidden && a.folder === b.folder && a.name === b.name;

const CodePath = ({ path }: { readonly path: string }) => {
  const ref = useRef<HTMLSpanElement>(null);
  const [cut, setCut] = useState<PathCut>(() => cutPath(path, Infinity, () => 0));
  useLayoutEffect(() => {
    const element = ref.current;
    if (!element) return;
    const style = getComputedStyle(element);
    const measure = textWidth(`${style.fontStyle} ${style.fontWeight} ${style.fontSize} ${style.fontFamily}`);
    const fit = (width: number) => setCut((previous) => {
      const next = cutPath(path, width, measure);
      return samePathCut(previous, next) ? previous : next;
    });
    fit(element.getBoundingClientRect().width);
    return watchWidth(element, fit);
  }, [path]);
  return (
    <span ref={ref} className="flex min-w-0" title={path}>
      {cut.hidden !== "" && (
        <span aria-hidden className="shrink-0" data-testid="recap-code-ellipsis">
          {PATH_ELLIPSIS}
        </span>
      )}
      {cut.hidden !== "" && (
        <span className="sr-only" data-testid="recap-code-hidden">
          {cut.hidden}
        </span>
      )}
      {cut.folder !== "" && (
        <span className="min-w-0 truncate" data-testid="recap-code-folder">
          {cut.folder}
        </span>
      )}
      <span className={cut.folder === "" ? "min-w-0 truncate" : "max-w-full shrink-0 truncate"} data-testid="recap-code-name">
        {cut.name}
      </span>
    </span>
  );
};

interface CodeRowsProps {
  readonly files: ReadonlyArray<CodeChange>;
  readonly rest: number;
}

const CodeRows = memo(
  ({ files, rest }: CodeRowsProps) => (
    <>
      {files.map((file) => (
        <li key={`code:${file.path}`} className="grid min-h-7 grid-cols-[1rem_1fr_auto] items-center gap-1.5 px-0.5" data-testid="recap-code-row">
          <span className="inline-flex w-4 text-(--recap-card-muted)">
            <FileCode aria-hidden className="size-3.5" />
          </span>
          <CodePath path={file.path} />
          {(file.change !== "modified" || file.repository === true) && <span className="text-xs text-(--recap-card-muted)">{changeTag(file)}</span>}
        </li>
      ))}
      {rest > 0 && (
        <li className="grid min-h-7 grid-cols-[1rem_1fr_auto] items-center gap-1.5 px-0.5 text-xs text-(--recap-card-muted)" data-testid="recap-code-more">
          <span />
          <span>{`and ${rest} more ${rest === 1 ? "file" : "files"}`}</span>
        </li>
      )}
    </>
  ),
  (before, after) => before.rest === after.rest && before.files.length === after.files.length && before.files.every((file, index) => file.path === after.files[index]!.path && file.change === after.files[index]!.change && file.repository === after.files[index]!.repository),
);

export interface RecapCardProps {
  readonly editor: CanvasReader | null;
  readonly turn: ChatTurn;
  readonly activities: ReadonlyArray<ChatActivity>;
  readonly running: boolean;
  /** The newest card offers every change of the chat. */
  readonly newest: boolean;
  readonly labelOf: (shapeId: string) => string;
  readonly onRevert: (turn: ChatTurn) => void;
  readonly onRollBack?: ((turn: ChatTurn, instance: string) => void) | undefined;
  readonly onDiff: (turn: ChatTurn, shapeId?: string) => void;
  readonly onDiffAll: () => void;
  readonly onLocate?: ((shapeId: string) => void) | undefined;
  readonly onOpenEditor?: ((shapeId: string) => void) | undefined;
}

export const RecapCard = memo(({ editor, turn, activities, running, newest, labelOf, onRevert, onRollBack, onDiff, onDiffAll, onLocate, onOpenEditor }: RecapCardProps) => {
  noteRender(`recap:${turn.turnId}`);
  const rows = useRecapRows(editor, activities, turn.files);
  const code = useMemo(() => codeCheckpointOf(activities, turn.turnId), [activities, turn.turnId]);
  const [open, setOpen] = useState(true);
  if (rows.length === 0 && code === undefined) return null;
  const count = rows.length + (code?.count ?? 0);
  const rest = code === undefined ? 0 : code.count - code.files.length;
  const spendLine = generationRecapLine(generationSpendOf(activities, turn.turnId));
  const changed = (turn.files?.length ?? 0) > 0;
  const reverted = turn.reverted;
  const skipLine = reverted ? revertSkipLine(reverted.skipped.map((shape) => ({ label: labelOf(shape.id), by: shape.by })), reverted.restored.length) : undefined;
  return (
    <section className="flex flex-col gap-1 rounded-xl border border-(--recap-card-border) bg-(--recap-card-surface) px-2 py-1.5 text-sm text-(--recap-card-foreground) shadow-xs/5" data-testid="recap-card" aria-label={`Files of turn ${turn.turnCount}`}>
      <header className="flex items-center gap-1.5">
        <Disclosure
          open={open}
          onToggle={() => setOpen(!open)}
          testId="recap-toggle"
          className="flex min-h-7 min-w-0 flex-1 cursor-pointer select-none items-center gap-1.5 rounded-md px-0.5 text-left text-(--recap-card-muted) transition-colors hover:bg-(--recap-card-toggle-surface-hover)/(--recap-card-toggle-surface-hover-opacity) focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-(--recap-card-ring-focus)/(--recap-card-ring-focus-opacity)"
        >
          <Chevron open={open} />
          <span className="font-medium text-(--recap-card-foreground)">{`${count} ${count === 1 ? "file" : "files"}`}</span>
          <span className="ml-auto pe-1 text-xs">{open ? "Hide" : "Show"}</span>
        </Disclosure>
        {newest && changed && (
          <Button variant="ghost" size="xs" onClick={onDiffAll}>
            View all changes
          </Button>
        )}
      </header>
      {spendLine !== undefined && (
        <p className="m-0 ps-1 text-xs text-(--recap-card-muted)" data-testid="recap-spend">
          {spendLine}
        </p>
      )}
      {open && (
        <ul className="m-0 flex list-none flex-col p-0">
          {rows.map((row) => {
            const Icon = row.kind in KIND_ICONS ? KIND_ICONS[row.kind as keyof typeof KIND_ICONS] : undefined;
            const artifact = row.kind === "page" || row.kind === "motion";
            return (
              <li key={row.shapeId} className="group grid min-h-7 grid-cols-[1rem_1fr_auto] items-center gap-1.5 px-0.5" data-testid="recap-row" data-deleted={row.deleted ? "" : undefined}>
                <span className="inline-flex w-4 text-(--recap-card-muted)">{Icon && <Icon aria-hidden className="size-3.5" />}</span>
                <span className="min-w-0 truncate group-data-deleted:text-(--recap-card-muted) group-data-deleted:line-through" data-testid="recap-label">
                  {row.label}
                </span>
                {row.deleted ? (
                  <span className="text-xs text-(--recap-card-muted)">deleted</span>
                ) : (
                  <span className="inline-flex items-center gap-0.5">
                    {row.rewritten && (
                      <Button variant="ghost" size="xs" onClick={() => onDiff(turn, row.shapeId)}>
                        <FileDiff aria-hidden />
                        View diff
                      </Button>
                    )}
                    {artifact && onOpenEditor && (
                      <Button variant="ghost" size="xs" onClick={() => onOpenEditor(row.shapeId)}>
                        <ExternalLink aria-hidden />
                        Editor
                      </Button>
                    )}
                    {onLocate && (
                      <Tip label="Locate on canvas" side="top">
                        <Button variant="ghost-muted" size="icon-xs" aria-label="Locate on canvas" onClick={() => onLocate(row.shapeId)}>
                          <Crosshair aria-hidden />
                        </Button>
                      </Tip>
                    )}
                  </span>
                )}
              </li>
            );
          })}
          {code !== undefined && <CodeRows files={code.files} rest={rest} />}
        </ul>
      )}
      {((changed && (reverted || !running)) || (code !== undefined && !running && (code.rolledBack || onRollBack !== undefined))) && (
        <footer className="flex flex-col items-start gap-1 border-t border-(--recap-card-border) pt-1.5">
          <div className="flex flex-wrap items-center gap-1">
            {changed &&
              (reverted ? (
                <span className="px-0.5 text-xs text-(--recap-card-muted)" data-testid="recap-reverted">
                  Reverted
                </span>
              ) : (
                !running && (
                  <Button variant="outline" size="xs" disabled={turn.revertRequestedAt !== undefined} onClick={() => onRevert(turn)}>
                    {code === undefined ? <Undo2 aria-hidden /> : <Shapes aria-hidden />}
                    {code === undefined ? "Revert this turn" : "Revert canvas changes"}
                  </Button>
                )
              ))}
            {code !== undefined &&
              !running &&
              (code.rolledBack ? (
                <span className="px-0.5 text-xs text-(--recap-card-muted)" data-testid="recap-rolled-back">
                  Code rolled back
                </span>
              ) : (
                onRollBack && (
                  <Button variant="outline" size="xs" onClick={() => onRollBack(turn, code.instance)}>
                    <FileCode aria-hidden />
                    Roll back code
                  </Button>
                )
              ))}
          </div>
          {skipLine && (
            <p className="m-0 px-0.5 text-xs text-(--recap-card-muted)" data-testid="recap-skipped">
              {skipLine}
            </p>
          )}
        </footer>
      )}
    </section>
  );
});
