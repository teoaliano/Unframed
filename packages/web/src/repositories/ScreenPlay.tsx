import type { ScreenShapeProps } from "@unframed/contracts";
import { withoutRestore } from "@unframed/domain";
import { ArrowLeft, ArrowRight, Play, RotateCw, Square } from "lucide-react";
import { useEffect } from "react";
import { react, useEditor, useValue, type Editor, type TLShapeId } from "tldraw";
import { Button } from "~/components/ui/button";
import { Tip } from "../chrome/ui.tsx";
import { useCanvasProject } from "../context.ts";
import { designOf } from "./designMode.ts";
import { playOf, postToScreen, reloadPlayed, startPlay, stopPlay } from "./playMode.ts";

const typingIn = (target: EventTarget | null): boolean =>
  target instanceof HTMLElement && (target.isContentEditable || target.closest("input, textarea, select, [contenteditable='true']") !== null);

const onlyScreen = (editor: Editor): string | undefined => {
  const ids = editor.getSelectedShapeIds();
  if (ids.length !== 1) return undefined;
  return editor.getShape(ids[0]!)?.type === "screen" ? ids[0] : undefined;
};

export const ScreenPlay = () => {
  const editor = useEditor();
  const project = useCanvasProject();
  useEffect(() => () => stopPlay(project), [project]);
  useEffect(
    () =>
      react("play follows selection", () => {
        const screen = playOf(project).get();
        if (screen === undefined) return;
        if (onlyScreen(editor) !== screen || designOf(project).get() !== undefined) stopPlay(project);
      }),
    [editor, project],
  );
  useEffect(() => {
    const down = (event: KeyboardEvent) => {
      if (event.metaKey || event.ctrlKey || event.altKey || event.shiftKey) return;
      if (typingIn(event.target) || typingIn(document.activeElement)) return;
      const playing = playOf(project).get();
      if (event.key === "Escape" && playing !== undefined) {
        stopPlay(project);
        event.preventDefault();
        event.stopPropagation();
        return;
      }
      if (event.key !== "Enter" || playing !== undefined || designOf(project).get() !== undefined || !editor.isIn("select.idle")) return;
      const screen = onlyScreen(editor);
      if (screen === undefined) return;
      startPlay(project, screen);
      event.preventDefault();
      event.stopPropagation();
    };
    window.addEventListener("keydown", down, true);
    return () => window.removeEventListener("keydown", down, true);
  }, [editor, project]);
  return null;
};

export const PlayButton = ({ shapeId }: { readonly shapeId: TLShapeId }) => {
  const project = useCanvasProject();
  return (
    <Tip label="Play (Enter)">
      <Button variant="ghost" size="icon-sm" aria-label="Play" data-testid="screen-play" onClick={() => startPlay(project, shapeId)}>
        <Play aria-hidden />
      </Button>
    </Tip>
  );
};

export const PlayControls = ({ shapeId }: { readonly shapeId: TLShapeId }) => {
  const editor = useEditor();
  const project = useCanvasProject();
  const route = useValue("played route", () => withoutRestore((editor.getShape(shapeId)?.props as ScreenShapeProps | undefined)?.route ?? "/"), [editor, shapeId]);
  return (
    <>
      <Tip label="Stop playing (Esc)">
        <Button variant="ghost" size="icon-sm" aria-label="Stop playing" data-testid="screen-stop-play" onClick={() => stopPlay(project, shapeId)}>
          <Square aria-hidden />
        </Button>
      </Tip>
      <Tip label="Back">
        <Button variant="ghost" size="icon-sm" aria-label="Back" onClick={() => postToScreen(project, shapeId, { type: "unframed:screen:history", go: -1 })}>
          <ArrowLeft aria-hidden />
        </Button>
      </Tip>
      <Tip label="Forward">
        <Button variant="ghost" size="icon-sm" aria-label="Forward" onClick={() => postToScreen(project, shapeId, { type: "unframed:screen:history", go: 1 })}>
          <ArrowRight aria-hidden />
        </Button>
      </Tip>
      <Tip label="Reload">
        <Button variant="ghost" size="icon-sm" aria-label="Reload" onClick={() => reloadPlayed(project, shapeId)}>
          <RotateCw aria-hidden />
        </Button>
      </Tip>
      <span className="max-w-60 truncate px-1.5 font-mono text-xs text-(--selection-toolbar-hint)" data-testid="screen-play-route">
        {route}
      </span>
    </>
  );
};

export const usePlaying = (shapeId: string): boolean => {
  const project = useCanvasProject();
  return useValue("screen playing", () => playOf(project).get() === shapeId, [project, shapeId]);
};
