import type { ScreenShapeProps } from "@unframed/contracts";
import { withoutRestore } from "@unframed/domain";
import { ArrowLeft, ArrowRight, Play, RotateCw, X } from "lucide-react";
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

const BAR = "pointer-events-auto absolute flex h-9 items-center gap-0.5 rounded-t-lg border border-b-0 border-(--screen-play-bar-border) bg-(--screen-play-bar-surface) px-1.5 font-sans text-(--screen-play-bar-foreground)";
const ROUND = "pointer-events-auto absolute";

interface Placed {
  readonly screen: string;
  readonly playing: boolean;
  readonly left: number;
  readonly top: number;
  readonly right: number;
}

const placedOf = (editor: Editor, project: string): Placed | undefined => {
  if (designOf(project).get() !== undefined || editor.getCameraState() === "moving" || !editor.isInAny("select.idle", "select.pointing_shape")) return undefined;
  const playing = playOf(project).get();
  const screen = playing ?? onlyScreen(editor);
  if (screen === undefined) return undefined;
  const bounds = editor.getShapePageBounds(screen as TLShapeId);
  if (bounds === undefined) return undefined;
  const topLeft = editor.pageToViewport({ x: bounds.minX, y: bounds.minY });
  const topRight = editor.pageToViewport({ x: bounds.maxX, y: bounds.minY });
  return { screen, playing: playing !== undefined, left: topLeft.x, top: topLeft.y, right: topRight.x };
};

export const PlayChrome = () => {
  const editor = useEditor();
  const project = useCanvasProject();
  const placed = useValue("play chrome", () => placedOf(editor, project), [editor, project]);
  if (placed === undefined) return null;
  if (!placed.playing)
    return (
      <Tip label="Play (Enter)">
        <Button variant="destructive" size="icon-xs" className={ROUND} style={{ left: placed.right - 24, top: placed.top - 28 }} aria-label="Play" data-testid="screen-frame-play" onPointerDown={(event) => event.stopPropagation()} onClick={() => startPlay(project, placed.screen)}>
          <Play className="fill-current" aria-hidden />
        </Button>
      </Tip>
    );
  return (
    <div className={BAR} style={{ left: placed.left, top: placed.top - 36, width: placed.right - placed.left }} data-testid="screen-play-bar" onPointerDown={(event) => event.stopPropagation()}>
      <PlayControls shapeId={placed.screen as TLShapeId} />
    </div>
  );
};

const PlayControls = ({ shapeId }: { readonly shapeId: TLShapeId }) => {
  const editor = useEditor();
  const project = useCanvasProject();
  const route = useValue("played route", () => withoutRestore((editor.getShape(shapeId)?.props as ScreenShapeProps | undefined)?.route ?? "/"), [editor, shapeId]);
  return (
    <>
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
      <span className="min-w-0 flex-1 truncate px-2 font-mono text-xs text-(--screen-play-bar-route)" data-testid="screen-play-route">
        {route}
      </span>
      <Tip label="Stop playing (Esc)">
        <Button variant="destructive" size="icon-xs" className="shrink-0" aria-label="Stop playing" data-testid="screen-stop-play" onClick={() => stopPlay(project, shapeId)}>
          <X aria-hidden />
        </Button>
      </Tip>
    </>
  );
};

export const usePlaying = (shapeId: string): boolean => {
  const project = useCanvasProject();
  return useValue("screen playing", () => playOf(project).get() === shapeId, [project, shapeId]);
};
