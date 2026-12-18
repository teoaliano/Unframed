import { Files, MessagesSquare, Package, Palette, type LucideIcon } from "lucide-react";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { useEditor } from "tldraw";
import { TooltipProvider } from "~/components/ui/tooltip";
import { PagesPanel } from "../canvasPages/PagesPanel.tsx";
import { useOpenablePageGuard } from "../canvasPages/pages.ts";
import { useEngine } from "../context.ts";
import { useFeature } from "../features.ts";
import { DrawerGrip, useDrawerWidth } from "./drawerGrip.tsx";
import { useSidebarWidth } from "./sidebarWidth.ts";
import { sidebar, useSidebarSection, type SidebarSection } from "./sidebar.ts";
import { useSlots } from "./slots.ts";
import { Tip } from "./ui.tsx";

export const SIDEBAR_WIDTH_VAR = "--sidebar-panel-width";

const SECTIONS: ReadonlyArray<{ readonly id: SidebarSection; readonly label: string; readonly Icon: LucideIcon }> = [
  { id: "pages", label: "Pages", Icon: Files },
  { id: "agent", label: "Agent", Icon: MessagesSquare },
  { id: "library", label: "Library", Icon: Package },
  { id: "kit", label: "Design system", Icon: Palette },
];

/** A panel's title row: its name, and the panel's own controls at the end. */
export const SidebarHeader = ({ title, children }: { readonly title: ReactNode; readonly children?: ReactNode }) => (
  <header className="flex h-12 shrink-0 items-center gap-1 pr-2 pl-3.5">
    <h2 className="m-0 min-w-0 flex-1 truncate text-sm font-medium text-(--sidebar-title)">{title}</h2>
    {children}
  </header>
);

const ICON_CLASS =
  "relative grid size-9 cursor-pointer before:absolute before:-inset-0.5 place-items-center rounded-lg text-(--sidebar-item-foreground) outline-none [transition:background-color_120ms_ease-out,color_120ms_ease-out,scale_160ms_var(--ease-out)] hover:bg-(--sidebar-item-surface-hover) hover:text-(--sidebar-item-foreground-active) focus-visible:ring-2 focus-visible:ring-(--border-focus) active:scale-[0.97] aria-pressed:bg-(--sidebar-item-surface-active) aria-pressed:text-(--sidebar-item-foreground-active) motion-reduce:active:scale-100";

const PANEL_CLASS =
  "pointer-events-auto absolute top-9 bottom-0 left-(--sidebar-rail-width) z-[590] box-border flex w-(--sidebar-panel-width) flex-col border-r border-(--sidebar-border) bg-(--sidebar-surface) font-sans [transform:none] opacity-100 [transition:transform_260ms_var(--ease-drawer),opacity_200ms_ease-out] data-[state=closed]:pointer-events-none data-[state=closed]:[transform:translateX(-100%)] data-[state=closed]:opacity-0 data-[state=closed]:[transition:transform_200ms_var(--ease-drawer),opacity_160ms_ease-out] motion-reduce:[transition:opacity_160ms_ease-out] motion-reduce:data-[state=closed]:[transform:none]";

/**
 * The sidebar on the canvas: a column of section icons along the left edge, under the top
 * bar, and beside it the open section's panel. Agent, Library and Design system each register
 * their panel as a slot; a second click on an open section's icon closes it.
 */
export const Sidebar = () => {
  const editor = useEditor();
  const engine = useEngine();
  const pagesOn = useFeature("canvas-pages");
  const section = useSidebarSection();
  useOpenablePageGuard(editor, pagesOn);
  const sections = pagesOn ? SECTIONS : SECTIONS.filter((each) => each.id !== "pages");
  const { agentPanel: AgentPanel, libraryPanel: LibraryPanel, kitPanel: KitPanel, agentActivity = 0 } = useSlots();
  const [width, saveWidth] = useSidebarWidth(engine);
  useDrawerWidth(SIDEBAR_WIDTH_VAR, width);
  const [shown, setShown] = useState(section);
  const panel = useRef<HTMLElement>(null);
  useEffect(() => {
    if (section !== null) setShown(section);
  }, [section]);
  useEffect(() => {
    const element = panel.current;
    if (section !== null || !element) return;
    const done = (event: TransitionEvent) => {
      if (event.target === element && event.propertyName === "opacity") setShown(null);
    };
    element.addEventListener("transitionend", done);
    const timer = setTimeout(() => setShown(null), 600);
    return () => {
      element.removeEventListener("transitionend", done);
      clearTimeout(timer);
    };
  }, [section]);
  useEffect(() => {
    const element = panel.current;
    if (!element) return;
    const mark = (event: KeyboardEvent) => editor.markEventAsHandled(event);
    element.addEventListener("keydown", mark);
    element.addEventListener("keyup", mark);
    return () => {
      element.removeEventListener("keydown", mark);
      element.removeEventListener("keyup", mark);
    };
  }, [editor]);
  const Panel = shown === "pages" && pagesOn ? PagesPanel : shown === "agent" ? AgentPanel : shown === "library" ? LibraryPanel : shown === "kit" ? KitPanel : undefined;
  const label = SECTIONS.find((each) => each.id === shown)?.label;
  // Beside tldraw's container, not in it, like the chat: its own panels would sit on top.
  const host = editor.getContainer().parentElement;
  const body = (
    <TooltipProvider delay={400}>
      <nav
        aria-label="Sidebar"
        data-slot="sidebar"
        data-testid="sidebar"
        className="pointer-events-auto absolute top-9 bottom-0 left-0 z-[610] box-border flex w-(--sidebar-rail-width) flex-col items-center gap-1 border-r border-(--sidebar-border) bg-(--sidebar-surface) py-2"
        onPointerDown={(event) => event.stopPropagation()}
      >
        {sections.map(({ id, label: name, Icon }) => (
          <Tip key={id} label={name} side="right">
            {/* oxlint-disable-next-line react/forbid-elements -- a sidebar section toggle with an activity count, painted with the sidebar's own tokens */}
            <button type="button" aria-label={name} aria-pressed={section === id} className={ICON_CLASS} onClick={() => sidebar.toggle(id)}>
              <Icon aria-hidden className="size-4.5" />
              {id === "agent" && agentActivity > 0 && (
                <span
                  data-testid="agent-activity"
                  className="absolute top-1 right-1 grid h-3.5 min-w-3.5 place-items-center rounded-full bg-(--sidebar-badge-surface) px-0.5 text-4xs leading-none font-semibold text-(--sidebar-badge-foreground) tabular-nums"
                >
                  {agentActivity}
                </span>
              )}
            </button>
          </Tip>
        ))}
      </nav>
      <section
        ref={panel}
        aria-label={label}
        data-slot="sidebar-panel"
        data-testid="sidebar-panel"
        data-section={shown ?? undefined}
        data-state={section === null ? "closed" : "open"}
        inert={section === null}
        className={PANEL_CLASS}
        onPointerDown={(event) => event.stopPropagation()}
        onContextMenu={(event) => event.stopPropagation()}
      >
        {Panel && <Panel />}
        <DrawerGrip edge="right" label="Resize sidebar" cssVar={SIDEBAR_WIDTH_VAR} onCommit={saveWidth} />
      </section>
    </TooltipProvider>
  );
  return host ? createPortal(body, host) : body;
};
