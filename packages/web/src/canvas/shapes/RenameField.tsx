import { nameRefusal } from "@unframed/domain";
import { useLayoutEffect, useRef, useState, type SyntheticEvent } from "react";
import { useEditor, useValue, type Editor, type TLShapeId } from "tldraw";
import { Input } from "~/components/ui/input";
import { renameShape, stopRename } from "../rename.ts";

export const fieldEvents = (editor: Editor) => ({
  onPointerDown: (event: SyntheticEvent) => editor.markEventAsHandled(event),
  onPointerUp: (event: SyntheticEvent) => editor.markEventAsHandled(event),
  onPointerMove: (event: SyntheticEvent) => editor.markEventAsHandled(event),
  onDoubleClick: (event: SyntheticEvent) => editor.markEventAsHandled(event),
});

const MIN_CHARS = 4;
const MAX_CHARS = 40;
const charsFor = (value: string) => Math.min(MAX_CHARS, Math.max(MIN_CHARS, value.length + 2));

export const RenameField = ({ shapeId, current, kind }: { readonly shapeId: TLShapeId; readonly current: string; readonly kind: string }) => {
  const editor = useEditor();
  const input = useRef<HTMLInputElement>(null);
  const finished = useRef(false);
  const [problem, setProblem] = useState<string>();
  const zoom = useValue("rename zoom", () => editor.getZoomLevel(), [editor]);

  useLayoutEffect(() => {
    const field = input.current;
    if (!field) return;
    const finish = (commit: boolean) => {
      if (finished.current) return;
      finished.current = true;
      if (commit && nameRefusal(field.value, current) === undefined) renameShape(editor, shapeId, field.value);
      stopRename(editor);
    };
    const onKeyDown = (event: KeyboardEvent) => {
      event.stopPropagation();
      if (event.isComposing) return;
      if (event.key === "Enter") {
        event.preventDefault();
        const refusal = nameRefusal(field.value, current);
        if (refusal !== undefined) setProblem(refusal);
        else finish(true);
      } else if (event.key === "Escape") {
        event.preventDefault();
        finish(false);
      }
    };
    const onInput = () => {
      field.size = charsFor(field.value);
      setProblem(undefined);
    };
    const onBlur = () => finish(true);
    const onPointerDown = (event: PointerEvent) => {
      if (event.target !== field) finish(true);
    };
    field.addEventListener("keydown", onKeyDown);
    field.addEventListener("input", onInput);
    document.addEventListener("pointerdown", onPointerDown, true);
    const frame = requestAnimationFrame(() => {
      field.focus();
      field.select();
      field.addEventListener("blur", onBlur);
    });
    return () => {
      cancelAnimationFrame(frame);
      field.removeEventListener("keydown", onKeyDown);
      field.removeEventListener("input", onInput);
      field.removeEventListener("blur", onBlur);
      document.removeEventListener("pointerdown", onPointerDown, true);
    };
  }, [editor, shapeId, current]);

  return (
    <span className="pointer-events-auto flex origin-bottom-left items-center gap-px" style={zoom < 1 ? { transform: `scale(${1 / zoom})` } : undefined}>
      <span data-testid="rename-prefix">@</span>
      <span className="inline-flex h-5 items-center overflow-hidden rounded-md border border-(--rename-field-border) bg-(--rename-field-surface) text-(--rename-field-foreground)">
        <Input
          ref={input}
          unstyled
          aria-label={`${kind} name`}
          aria-invalid={problem !== undefined ? true : undefined}
          defaultValue={current}
          size={charsFor(current)}
          spellCheck={false}
          autoComplete="off"
          {...fieldEvents(editor)}
        />
      </span>
      {problem !== undefined && (
        <span role="alert" className="ml-1.5 whitespace-nowrap text-(--rename-field-error-foreground)">
          {problem}
        </span>
      )}
    </span>
  );
};
