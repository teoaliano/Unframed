/**
 * The agent on the canvas (spec 08): the sidebar's Agent panel with the project's chats, the
 * composer's Agent tray, and the open chat: in the sidebar over the list, floating as a
 * composer with the conversation above it, or floating as a window, as the chat layout
 * setting says.
 */
import { CHAT_WINDOW_LIMITS, chatContainer, chatWaits, PANEL_MARGIN, readChatWindow, type ChatContainer, type PanelEdge } from "@unframed/domain";
import { Sparkles } from "lucide-react";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { useEditor, type TLShapeId } from "tldraw";
import { registerSlot, type AgentTrayProps } from "../chrome/slots.ts";
import { useSlots } from "../chrome/slots.ts";
import { Button } from "~/components/ui/button";
import { TOP_BAR_HEIGHT } from "~/components/ui/top-bar";
import { cn } from "~/lib/utils";
import { useFloatingPlacement } from "../artifacts/panelPlacement.ts";
import { panelPrefsHook } from "../artifacts/panelPrefs.ts";
import { useCanvasProject, useEngine } from "../context.ts";
import { AgentRail } from "./rail/AgentRail.tsx";
import { useNarrowWindow } from "../chrome/narrowWindow.ts";
import { sidebar } from "../chrome/sidebar.ts";
import { ToolbarAgentTray } from "./composer/AgentTray.tsx";
import { providerMessage } from "./providers.ts";
import { QueueSender } from "./queue.tsx";
import { EMPTY_DRAFT, NEW_CHAT, useChatClient, useChatLayout, useChats, useProviders, useRailUi, type ChatClient } from "./store.ts";

export const CHAT_WINDOW_KEY = "agent.chatWindow";

const useChatWindowPrefs = panelPrefsHook(CHAT_WINDOW_KEY, readChatWindow);

/** The floating composer keeps this far above the bottom toolbar, and the conversation this far below the top bar. */
const COMPOSER_GAP = 12;

/** The floating composer is at least this wide, so its prompt reads in full beside a short toolbar. */
const COMPOSER_MIN_WIDTH = 640;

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


/** How long the rail waits for its own transitionend before it unmounts anyway: a hidden tab fires none. */
const EXIT_GUARANTEE_MS = 600;

/**
 * Keeps the rail mounted through its exit and unmounts it on its own `transitionend`
 * (transform or opacity). A CSS transition, so reopening mid-exit reverses from where it is.
 * A chat closed by moving it to a container it was never shown in leaves at once, with no exit.
 */
const RailMotion = ({
  open,
  place,
  children,
}: {
  readonly open: boolean;
  readonly place: string;
  readonly children: (ref: (element: HTMLElement | null) => void, state: "open" | "closed") => ReactNode;
}) => {
  const [mounted, setMounted] = useState(open);
  const element = useRef<HTMLElement | null>(null);
  const shownIn = useRef(place);
  const leftBehind = !open && place !== shownIn.current;
  useEffect(() => {
    if (open) {
      shownIn.current = place;
      setMounted(true);
    }
  }, [open, place]);
  useEffect(() => {
    if (leftBehind) setMounted(false);
  }, [leftBehind]);
  useEffect(() => {
    if (open || !mounted) return;
    const rail = element.current;
    const done = () => setMounted(false);
    const onEnd = (event: TransitionEvent) => {
      if (event.target === rail && (event.propertyName === "transform" || event.propertyName === "opacity")) done();
    };
    rail?.addEventListener("transitionend", onEnd);
    const timer = setTimeout(done, EXIT_GUARANTEE_MS);
    return () => {
      rail?.removeEventListener("transitionend", onEnd);
      clearTimeout(timer);
    };
  }, [open, mounted]);
  if ((!open && !mounted) || leftBehind) return null;
  return <>{children((node) => (element.current = node), open ? "open" : "closed")}</>;
};

/**
 * The selection toolbar's outline Agent button; with no provider ready its tooltip is the
 * provider's message. A native tooltip: a tooltip component in the bar, which morphs into
 * the composer under the pointer, took the composer's focus now and then.
 */
const ToolbarAgentButton = ({ client, onOpen }: { readonly client: ChatClient; readonly onOpen: () => void }) => {
  const { statuses } = useProviders(client);
  return (
    <Button
      variant="outline"
      size="sm"
      title={providerMessage(statuses)}
      onPointerEnter={() => void client.loadProviders()}
      onFocus={() => void client.loadProviders()}
      onClick={() => {
        void client.loadProviders();
        onOpen();
      }}
    >
      <Sparkles aria-hidden />
      Agent
    </Button>
  );
};

/** How many chats run or wait for the person: the count on the sidebar's Agent icon. */
const AgentActivity = ({ client }: { readonly client: ChatClient }) => {
  const count = useChats(client).filter((chat) => chat.status === "running" || chatWaits(chat)).length;
  useEffect(() => (count > 0 ? registerSlot("agentActivity", count) : undefined), [count]);
  return null;
};

export const AgentHost = () => {
  const editor = useEditor();
  const engine = useEngine();
  const project = useCanvasProject();
  const { openArtifact } = useSlots();
  const client = useChatClient(engine, project);

  const locate = useCallback(
    (id: string) => {
      const bounds = editor.getShapePageBounds(id as TLShapeId);
      if (bounds) editor.zoomToBounds(bounds, { inset: 120, targetZoom: Math.min(1, editor.getZoomLevel() * 2), animation: { duration: 220 } });
    },
    [editor],
  );

  useEffect(() => {
    const Panel = () => <AgentPanel client={client} onLocate={locate} {...(openArtifact ? { onOpenEditor: (id: string) => openArtifact(editor, id as TLShapeId) } : {})} />;
    const OnToolbar = ({ onOpen }: { readonly onOpen: () => void }) => <ToolbarAgentButton client={client} onOpen={onOpen} />;
    const controls = {
      open: () => {
        void client.loadProviders();
        sidebar.open("agent");
      },
      startChat: (text: string) => {
        void client.loadProviders();
        client.setUi({ open: true, chosen: NEW_CHAT, collapsed: false });
        client.setDraft(NEW_CHAT, { ...EMPTY_DRAFT, text });
      },
    };
    const stops = [
      registerSlot("agentPanel", Panel),
      registerSlot("agentTray", ToolbarAgentTray),
      registerSlot("agentToolbarButton", OnToolbar),
      registerSlot("agentControls", controls),
    ];
    return () => {
      for (const stop of stops) stop();
    };
  }, [client, editor, locate, openArtifact]);

  return (
    <>
      <QueueSender client={client} />
      <AgentActivity client={client} />
      <CanvasRail client={client} onLocate={locate} openArtifact={openArtifact ? (id: string) => openArtifact(editor, id as TLShapeId) : undefined} />
    </>
  );
};

/** Where the open chat goes: in the sidebar over the list, unless the layout floats it on the canvas. */
const useContainer = (client: ChatClient): ChatContainer => chatContainer(useChatLayout(client), useNarrowWindow());

const inSidebar = (container: ChatContainer) => container === "rail" || container === "sheet";

/** The sidebar's Agent panel: the list, and the open chat over it when chats open in the sidebar. */
const AgentPanel = ({ client, onLocate, onOpenEditor }: { readonly client: ChatClient; readonly onLocate: (id: string) => void; readonly onOpenEditor?: (id: string) => void }) => (
  <AgentRail project={client.project} container="panel" listOnly={!inSidebar(useContainer(client))} onLocate={onLocate} {...(onOpenEditor ? { onOpenEditor } : {})} />
);

interface ComposerColumn {
  readonly bottom: number;
  readonly left: number;
  readonly right: number;
}

/**
 * The floating composer's column: it ends a gap above the bottom toolbar and is centred on
 * it, as wide as the toolbar or COMPOSER_MIN_WIDTH, whichever is wider, kept clear of the
 * sidebar and inside the host's right side.
 */
const useComposerColumn = (on: boolean): ComposerColumn | undefined => {
  const editor = useEditor();
  const [column, setColumn] = useState<ComposerColumn>();
  useLayoutEffect(() => {
    if (!on) return;
    const container = editor.getContainer();
    const host = container.parentElement ?? container;
    const measure = () => {
      const found = container.querySelector<HTMLElement>("[data-unframed-toolbar]")?.getBoundingClientRect();
      const bar = found && found.width > 0 && found.height > 0 ? found : undefined;
      const room = host.getBoundingClientRect();
      const covered = [...host.querySelectorAll<HTMLElement>("[data-slot='sidebar'], [data-slot='sidebar-panel'][data-state='open']")].reduce((edge, element) => Math.max(edge, element.getBoundingClientRect().right - room.left), 0);
      const centre = bar ? bar.left + bar.width / 2 - room.left : (covered + room.width) / 2;
      const half = Math.max(bar?.width ?? 0, COMPOSER_MIN_WIDTH) / 2;
      const next = {
        bottom: Math.max(0, Math.round(room.bottom - (bar?.top ?? room.bottom))) + COMPOSER_GAP,
        left: Math.round(Math.max(covered + PANEL_MARGIN, centre - half)),
        right: Math.round(Math.max(PANEL_MARGIN, room.width - (centre + half))),
      };
      setColumn((current) => (current?.bottom === next.bottom && current.left === next.left && current.right === next.right ? current : next));
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(host);
    const bar = container.querySelector<HTMLElement>("[data-unframed-toolbar]");
    if (bar) observer.observe(bar);
    const sidebar = new MutationObserver(measure);
    sidebar.observe(host, { subtree: true, attributeFilter: ["data-state", "data-section"] });
    window.addEventListener("resize", measure);
    return () => {
      observer.disconnect();
      sidebar.disconnect();
      window.removeEventListener("resize", measure);
    };
  }, [editor, on]);
  return column;
};

interface ChatProps {
  readonly onClose: () => void;
  readonly onLocate: (id: string) => void;
  readonly onOpenEditor?: (id: string) => void;
}

/**
 * The chat on a wide enough canvas, in whichever container the layout setting picks. One
 * element whatever the container, so changing it keeps the transcript, the tabs and the draft.
 */
const CanvasChat = ({
  client,
  container,
  motion,
  chatProps,
}: {
  readonly client: ChatClient;
  readonly container: "window" | "composer";
  readonly motion: { readonly ref: (element: HTMLElement | null) => void; readonly state: "open" | "closed" };
  readonly chatProps: ChatProps;
}) => {
  const editor = useEditor();
  const engine = useEngine();
  const ui = useRailUi(client);
  const [prefs, savePrefs] = useChatWindowPrefs(engine);
  const [element, setElement] = useState<HTMLElement | null>(null);
  const motionRef = useRef(motion.ref);
  motionRef.current = motion.ref;
  const ref = useCallback((node: HTMLElement | null) => {
    motionRef.current(node);
    setElement(node);
  }, []);
  const floating = container === "window" && prefs !== undefined;
  const placement = useFloatingPlacement({
    editor,
    element,
    firstPlace: () => ({ left: PANEL_MARGIN, top: TOP_BAR_HEIGHT + PANEL_MARGIN }),
    floating,
    prefs,
    save: savePrefs,
    limits: CHAT_WINDOW_LIMITS,
  });
  const column = useComposerColumn(container === "composer");
  const style: CSSProperties | undefined =
    container === "composer"
      ? { top: TOP_BAR_HEIGHT + COMPOSER_GAP, bottom: column?.bottom ?? 0, left: column?.left ?? 0, right: column?.right ?? 0, visibility: column === undefined ? "hidden" : undefined }
      : undefined;
  const onConversation = useCallback(
    (open: boolean) => {
      if (open) void client.loadProviders();
      client.setUi({ collapsed: !open });
    },
    [client],
  );
  return (
    <AgentRail
      project={client.project}
      motion={{ ref, state: motion.state }}
      container={container}
      conversationOpen={!ui.collapsed}
      onConversation={onConversation}
      onHeaderPointerDown={(event) => {
        if (floating && (event.target as Element).closest("button") === null) placement.startMove(event);
      }}
      onMoveKey={(key, resize) => floating && placement.nudge(key, resize ? "resize" : "move")}
      {...(style ? { style } : {})}
      {...chatProps}
    >
      {floating &&
        EDGES.map(([edge, place]) => (
          <div
            key={edge}
            aria-hidden
            data-panel-edge={edge}
            className={cn("absolute z-10 touch-none", place)}
            onPointerDown={(event) => {
              event.stopPropagation();
              placement.startResize(event, edge);
            }}
          />
        ))}
    </AgentRail>
  );
};

/**
 * The open chat outside the sidebar. In the sidebar's layouts, opening a chat opens the
 * Agent panel to show it; floating, the chat shows on the canvas while a chat is open.
 */
const CanvasRail = ({ client, onLocate, openArtifact }: { readonly client: ChatClient; readonly onLocate: (id: string) => void; readonly openArtifact: ((id: string) => void) | undefined }) => {
  const editor = useEditor();
  const ui = useRailUi(client);
  const container = useContainer(client);
  const docked = inSidebar(container);
  useEffect(() => {
    if (ui.open && docked) sidebar.open("agent");
  }, [ui.open, ui.chosen, docked]);
  const close = useCallback(() => client.setUi({ open: false }), [client]);
  const props = useMemo(() => ({ onClose: close, onLocate, ...(openArtifact ? { onOpenEditor: openArtifact } : {}) }), [close, onLocate, openArtifact]);
  if (docked) return null;
  // Beside tldraw's container, not in it: its own panels (the style panel) would sit on top of the chat.
  const host = editor.getContainer().parentElement;
  const chat = <RailMotion open={ui.open} place={container}>{(ref, state) => <CanvasChat client={client} container={container} motion={{ ref, state }} chatProps={props} />}</RailMotion>;
  return host ? createPortal(chat, host) : chat;
};

export type { AgentTrayProps };
