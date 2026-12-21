import type { ArtifactShapeProps, ScreenShapeProps } from "@unframed/contracts";
import {
  addScreenParameterInstruction,
  applyScreenParametersInstruction,
  suggestScreenParametersInstruction,
  artifactTitle,
  isArtifactKind,
  NO_BRIDGE,
  type ArtifactKind,
  type PanelEdge,
  type PanelPrefs,
  type ScreenParametersContext,
} from "@unframed/domain";
import { GripVertical, PanelRight, PictureInPicture2, SlidersHorizontal, X } from "lucide-react";
import { useEffect, useRef, useState, type PointerEvent as ReactPointerEvent } from "react";
import { useEditor, useValue, type TLShapeId } from "tldraw";
import { Button } from "~/components/ui/button";
import { Sheet, SheetPopup } from "~/components/ui/sheet";
import { TOP_BAR_HEIGHT } from "~/components/ui/top-bar";
import { cn } from "~/lib/utils";
import { useWheelToCanvasOn } from "../canvas/wheelToCanvas.ts";
import { DrawerGrip, useDrawerWidth } from "../chrome/drawerGrip.tsx";
import { useNarrowWindow } from "../chrome/narrowWindow.ts";
import { Tip } from "../chrome/ui.tsx";
import { useCanvasProject, useEngine } from "../context.ts";
import { repositoryState } from "../repositories/store.ts";
import { ParametersContent, type ParameterInstructions } from "./editor/Parameters.tsx";
import { NativeParameters } from "./NativeParameters.tsx";
import { useNativePanel } from "../native/panelBridge.ts";
import { canvasRoom, placeBeside } from "../generate/floating.ts";
import { useFloatingPlacement } from "./panelPlacement.ts";
import { usePanelPrefs } from "./panelPrefs.ts";
import { artifactsOf } from "./state.ts";

const stop = (event: { stopPropagation(): void }) => event.stopPropagation();

export const screenInstructions = (screen: ScreenParametersContext | undefined): ParameterInstructions | undefined =>
  screen === undefined
    ? undefined
    : {
        add: (wanted) => addScreenParameterInstruction({ ...screen, wanted }),
        apply: (name, values) => applyScreenParametersInstruction({ ...screen, name, values }),
        suggest: () => suggestScreenParametersInstruction(screen),
      };

type Shown = "float" | "dock" | "sheet";

const FLOAT_CLASS =
  "pointer-events-auto invisible absolute top-0 left-0 z-[500] box-border flex w-80 flex-col overflow-hidden rounded-xl border border-(--parameters-panel-border) bg-(--parameters-panel-surface) font-sans text-(--parameters-panel-foreground) shadow-lg/5 opacity-100 [scale:1] [transition:opacity_150ms_ease-out,scale_150ms_ease-out] starting:opacity-0 starting:[scale:0.97] motion-reduce:[transition:opacity_150ms_ease-out] motion-reduce:starting:[scale:1]";

const DOCK_CLASS =
  "pointer-events-auto absolute right-0 bottom-0 z-[500] box-border flex w-(--parameters-dock-width) flex-col border-l border-(--parameters-dock-border) bg-(--parameters-dock-surface) font-sans text-(--parameters-dock-foreground) [transform:none] opacity-100 [transition:transform_260ms_var(--ease-drawer),opacity_200ms_ease-out] starting:[transform:translateX(100%)] starting:opacity-0 motion-reduce:[transition:opacity_160ms_ease-out] motion-reduce:starting:[transform:none]";

const DOCK_WIDTH_VAR = "--parameters-dock-width";

const EDGES: ReadonlyArray<readonly [PanelEdge, string]> = [
  ["n", "inset-x-3 top-0 h-1.5 cursor-ns-resize"],
  ["s", "inset-x-3 bottom-0 h-1.5 cursor-ns-resize"],
  ["w", "inset-y-3 start-0 w-1.5 cursor-ew-resize"],
  ["e", "inset-y-3 end-0 w-1.5 cursor-ew-resize"],
  ["nw", "top-0 start-0 size-3 cursor-nwse-resize"],
  ["se", "bottom-0 end-0 size-3 cursor-nwse-resize"],
  ["ne", "top-0 end-0 size-3 cursor-nesw-resize"],
  ["sw", "bottom-0 start-0 size-3 cursor-nesw-resize"],
];

const SHEET_CLASS = "relative box-border flex size-full min-h-0 flex-col bg-(--parameters-sheet-surface) font-sans text-(--parameters-sheet-foreground)";

export const ParametersPanel = ({ shapeId }: { readonly shapeId: TLShapeId }) => {
  const editor = useEditor();
  const engine = useEngine();
  const narrow = useNarrowWindow();
  const native = useNativePanel();
  const [prefs, savePrefs] = usePanelPrefs(engine);
  const [element, setElement] = useState<HTMLElement | null>(null);
  const project = useCanvasProject();
  const facts = useValue(
    "tuned artifact",
    (): { kind: ArtifactKind; title: string; dials: Readonly<Record<string, unknown>> | undefined; screen?: ScreenParametersContext | undefined; notice?: string | undefined } | undefined => {
      const shape = editor.getShape(shapeId);
      if (shape?.type === "screen") {
        const props = shape.props as ScreenShapeProps;
        const state = repositoryState(project);
        const instance = state.instances.get().get(props.instance);
        const screen = instance === undefined ? undefined : { route: props.route, branch: instance.branch, worktree: instance.worktree };
        return { kind: "page", title: `${props.title} ${props.route}`.trim(), dials: props.dials, screen, notice: state.bridges.get().get(shapeId) === false ? NO_BRIDGE : undefined };
      }
      if (!shape || !isArtifactKind(shape.type)) return undefined;
      const props = shape.props as ArtifactShapeProps;
      return { kind: shape.type as ArtifactKind, title: artifactTitle(props), dials: props.dials };
    },
    [editor, shapeId, project],
  );
  const announcement = useValue("tuned announcement", () => artifactsOf(editor).heard.get().get(shapeId), [editor, shapeId]);
  const close = () => artifactsOf(editor).tuning.set(undefined);
  const shown: Shown | undefined = prefs === undefined ? undefined : prefs.mode === "float" ? "float" : narrow ? "sheet" : "dock";
  const firstPlace = (size: { readonly w: number; readonly h: number }) => {
    const bounds = editor.getShapePageBounds(shapeId);
    const topLeft = bounds ? editor.pageToViewport({ x: bounds.minX, y: bounds.minY }) : { x: 0, y: 0 };
    const bottomRight = bounds ? editor.pageToViewport({ x: bounds.maxX, y: bounds.maxY }) : { x: 0, y: 0 };
    return placeBeside({ x: topLeft.x, y: topLeft.y, w: bottomRight.x - topLeft.x, h: bottomRight.y - topLeft.y }, size, { ...canvasRoom(editor), parameters: undefined });
  };
  const placement = useFloatingPlacement({ editor, element, firstPlace, floating: shown === "float", prefs, save: savePrefs });
  useDrawerWidth(DOCK_WIDTH_VAR, prefs?.dockW);
  const live = useRef({ close, placement });
  live.current = { close, placement };
  useWheelToCanvasOn(editor, shown === "sheet" ? null : element);

  useEffect(() => {
    if (shown === undefined) return;
    const container = editor.getContainer();
    container.dataset.parametersPanel = shown;
    return () => {
      delete container.dataset.parametersPanel;
    };
  }, [editor, shown]);

  useEffect(() => {
    if (!element) return;
    const onKey = (event: KeyboardEvent) => {
      event.stopPropagation();
      if (event.type !== "keydown" || event.defaultPrevented) return;
      const handle = event.target instanceof Element ? event.target.closest<HTMLElement>("[data-panel-handle]")?.dataset.panelHandle : undefined;
      if (handle === "move" && live.current.placement.nudge(event.key, event.shiftKey ? "resize" : "move")) {
        event.preventDefault();
        return;
      }
      if (event.key !== "Escape") return;
      event.preventDefault();
      live.current.close();
    };
    element.addEventListener("keydown", onKey);
    element.addEventListener("keyup", onKey);
    return () => {
      element.removeEventListener("keydown", onKey);
      element.removeEventListener("keyup", onKey);
    };
  }, [element]);

  const post = (values: unknown) => artifactsOf(editor).posts.get(shapeId)?.(values);
  if (native && facts) {
    return <NativeParameters shapeId={shapeId} kind={facts.kind} title={facts.title === "" ? shapeId.replace(/^shape:/, "") : facts.title} announcement={announcement} saved={facts.dials} post={post} close={close} />;
  }
  if (!facts || !prefs || shown === undefined) return null;
  const title = facts.title === "" ? shapeId.replace(/^shape:/, "") : facts.title;
  const floating = shown === "float";
  const switchMode = () => savePrefs({ ...prefs, mode: prefs.mode === "dock" ? "float" : "dock" } satisfies PanelPrefs);
  const onHeaderDown = (event: ReactPointerEvent<HTMLElement>) => {
    stop(event);
    if (floating && (event.target as Element).closest("button") === null) placement.startMove(event);
  };

  const panel = (
    <section
      key={shown}
      ref={setElement}
      aria-label={`Parameters for ${title}`}
      data-testid="artifact-parameters-panel"
      data-mode={prefs.mode}
      data-shown={shown}
      data-slot={shown === "dock" ? "parameters-dock" : undefined}
      data-unframed-parameters-panel={shown === "sheet" ? undefined : ""}
      className={shown === "float" ? FLOAT_CLASS : shown === "dock" ? DOCK_CLASS : SHEET_CLASS}
      style={shown === "dock" ? { top: TOP_BAR_HEIGHT } : undefined}
      onPointerDown={stop}
      onPointerMove={stop}
      onPointerUp={stop}
      onClick={stop}
      onDoubleClick={stop}
    >
      <header
        className={cn("flex h-12 flex-none items-center gap-1 border-b ps-2.5 pe-2", floating && "cursor-grab touch-none select-none active:cursor-grabbing")}
        onPointerDown={onHeaderDown}
      >
        {floating && (
          <Tip label="Move (drag, or arrow keys; Shift resizes)">
            <span
              role="button"
              tabIndex={0}
              aria-label="Move parameters"
              aria-keyshortcuts="ArrowUp ArrowDown ArrowLeft ArrowRight Shift+ArrowUp Shift+ArrowDown Shift+ArrowLeft Shift+ArrowRight"
              data-panel-handle="move"
              className="-ms-1 flex h-6 w-4 shrink-0 items-center justify-center rounded-sm text-(--parameters-panel-icon) outline-none focus-visible:ring-2 focus-visible:ring-(--parameters-panel-ring)"
            >
              <GripVertical aria-hidden className="size-3.5" />
            </span>
          </Tip>
        )}
        <SlidersHorizontal aria-hidden className="me-1 size-4 shrink-0 text-(--parameters-panel-icon)" />
        <span className="min-w-0 flex-1 truncate text-sm font-semibold">Parameters</span>
        <Tip label={floating ? "Dock to the right" : "Float"}>
          <Button variant="ghost" size="icon-sm" aria-label={floating ? "Dock parameters to the right" : "Float parameters"} onClick={switchMode}>
            {floating ? <PanelRight aria-hidden /> : <PictureInPicture2 aria-hidden />}
          </Button>
        </Tip>
        <Tip label="Close (Esc)">
          <Button variant="ghost" size="icon-sm" aria-label="Close parameters" onClick={close}>
            <X aria-hidden />
          </Button>
        </Tip>
      </header>
      <div className={cn("min-h-0 flex-1 overflow-y-auto overflow-x-hidden", announcement === undefined && "pb-2.5", shown === "dock" && "pb-16")} data-scrolls="true">
        <ParametersContent
          shapeId={shapeId}
          kind={facts.kind}
          title={title}
          announcement={announcement}
          saved={facts.dials}
          post={post}
          place="canvas"
          notice={facts.notice}
          instructions={screenInstructions(facts.screen)}
        />
      </div>
      {floating &&
        EDGES.map(([edge, place]) => (
          <div
            key={edge}
            aria-hidden
            data-panel-edge={edge}
            className={cn("absolute z-10 touch-none", place)}
            onPointerDown={(event) => {
              stop(event);
              placement.startResize(event, edge);
            }}
          />
        ))}
      {shown === "dock" && <DrawerGrip edge="left" label="Resize parameters drawer" cssVar={DOCK_WIDTH_VAR} onCommit={(dockW) => savePrefs({ ...prefs, dockW })} />}
    </section>
  );

  if (shown !== "sheet") return panel;
  return (
    <Sheet open onOpenChange={(open) => !open && close()}>
      <SheetPopup side="right" showCloseButton={false} className="mb-12 w-[min(88vw,var(--parameters-sheet-width))]">
        {panel}
      </SheetPopup>
    </Sheet>
  );
};
