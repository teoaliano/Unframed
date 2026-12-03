import { clearAllChats, clearedNotice, resetMoment, tabLabel, usageLimitHit } from "@unframed/domain";
import { BrushCleaning, ChevronDown, ChevronLeft, CircleAlert, Gauge, GripVertical, MessagesSquare, Plus, Search, X } from "lucide-react";
import { lazy, Suspense, useEffect, useMemo, useRef, useState, type CSSProperties, type PointerEvent as ReactPointerEvent, type ReactNode } from "react";
import { useMaybeEditor, useValue } from "tldraw";
import { Button } from "~/components/ui/button";
import { Separator } from "~/components/ui/separator";
import { HitArea, Tip } from "../../chrome/ui.tsx";
import { useEngine } from "../../context.ts";
import { showNotice } from "../../toasts.tsx";
import { AgentTray } from "../composer/AgentTray.tsx";
import { NoticeStack, type ComposerNotice } from "../composer/notices.tsx";
import { noProviderReady } from "../providers.ts";
import { ConfirmDialog } from "../ConfirmDialog.tsx";
import { sidebar } from "../../chrome/sidebar.ts";
// Loaded when first opened: the diff renderer and its highlighter are heavy, and a page that never diffs should not pay for them.
/** Session failures dismissed while the app runs, by chat and text. */
const dismissedSessionErrors = new Set<string>();

const DiffPanel = lazy(() => import("../diff/DiffPanel.tsx").then((module) => ({ default: module.DiffPanel })));
import { NEW_CHAT, useChatClient, useChats, useProviders, useRailUi, useWatchedThread } from "../store.ts";
import { EMPTY_CHAT, Transcript } from "../transcript/Transcript.tsx";
import { NoProvider } from "./NoProvider.tsx";
import { ChatActions, ChatList, ChatStatus, RenameField } from "./ChatList.tsx";
import { ThreadSearch } from "./ThreadSearch.tsx";
import { platform } from "../../canvas/platform.ts";

export interface AgentRailProps {
  readonly project: string;
  /** The editor's left column (spec 09): no transition, no Close, no Locate. */
  readonly embedded?: boolean;
  /** Inside the kit Sheet, on a window too narrow to dock it: the Sheet is the surface and the motion. */
  readonly inSheet?: boolean;
  /** The artifacts the list's selection filter narrows to, in place of the canvas selection. */
  readonly filterTo?: ReadonlyArray<string>;
  readonly onLocate?: (shapeId: string) => void;
  readonly onOpenEditor?: (shapeId: string) => void;
  /** Close, and in the editor (`embedded`) what Escape does when no field or popup has the key. */
  readonly onClose?: () => void;
  /** The floating chat's entrance and exit: its element and whether it is arriving or leaving. */
  readonly motion?: { readonly ref: (element: HTMLElement | null) => void; readonly state: "open" | "closed" };
  /**
   * On the canvas, what holds the chat: the sidebar's Agent panel, a floating window, or a floating composer with the
   * conversation above it. The panel shows the list, and an open chat over it unless chats open on the canvas (`listOnly`).
   */
  readonly container?: "panel" | "window" | "composer";
  readonly listOnly?: boolean;
  /** In the floating composer: whether the conversation above it is showing. */
  readonly conversationOpen?: boolean;
  readonly onConversation?: (open: boolean) => void;
  /** In the floating window: what a press on the header starts, and what an arrow key on its Move handle does. */
  readonly onHeaderPointerDown?: (event: ReactPointerEvent<HTMLElement>) => void;
  readonly onMoveKey?: (key: string, resize: boolean) => boolean;
  /** Where the floating composer's column starts and ends. */
  readonly style?: CSSProperties;
  /** Drawn last inside the chat, over it: the floating window's resize edges. */
  readonly children?: ReactNode;
}

const ARTIFACT_TYPES = new Set(["page", "motion"]);

/** A key typed in a text field or a menu, dialog or list belongs there, not to the editor around the rail. */
const keyIsTaken = (target: EventTarget | null): boolean => {
  const element = target instanceof HTMLElement ? target : null;
  if (!element) return false;
  return (
    element.isContentEditable ||
    element.tagName === "INPUT" ||
    element.tagName === "TEXTAREA" ||
    element.closest("[contenteditable='true'], [role='menu'], [role='dialog'], [role='alertdialog'], [role='listbox']") !== null
  );
};

const WINDOW_CLASS =
  "pointer-events-auto invisible absolute top-0 left-0 z-[600] box-border flex flex-col rounded-xl border border-(--agent-rail-docked-border) bg-(--agent-rail-docked-surface) bg-clip-padding font-sans text-(--agent-rail-foreground) shadow-lg/5 opacity-100 [scale:1] [transition:opacity_150ms_ease-out,scale_150ms_ease-out] starting:opacity-0 starting:[scale:0.97] data-[state=closed]:pointer-events-none data-[state=closed]:opacity-0 data-[state=closed]:[scale:0.97] motion-reduce:[transition:opacity_150ms_ease-out] motion-reduce:starting:[scale:1] motion-reduce:data-[state=closed]:[scale:1]";

const COMPOSER_CLASS = "pointer-events-none absolute inset-x-0 z-[600] box-border flex flex-col items-center justify-end gap-2 font-sans text-(--agent-rail-foreground)";

const CONVERSATION_CLASS =
  "pointer-events-auto relative box-border flex min-h-0 w-full flex-1 flex-col rounded-xl border border-(--agent-rail-docked-border) bg-(--agent-rail-docked-surface) bg-clip-padding shadow-lg/5 opacity-100 [translate:0] [transition:opacity_150ms_ease-out,translate_150ms_ease-out,visibility_150ms] data-[state=closed]:invisible data-[state=closed]:pointer-events-none data-[state=closed]:opacity-0 data-[state=closed]:[translate:0_8px] motion-reduce:[transition:opacity_150ms_ease-out,visibility_150ms] motion-reduce:data-[state=closed]:[translate:0]";

const TRAY_CLASS = "flex min-h-0 flex-col px-2.5 pb-2.5";

const FLOATING_TRAY_CLASS = "pointer-events-auto flex min-h-0 w-full shrink-0 flex-col";

/** A key on a menu, dialog or list inside the chat is theirs: Escape there closes them, not the chat. */
const keyInPopup = (target: EventTarget | null): boolean =>
  target instanceof Element && target.closest("[role='menu'], [role='dialog'], [role='alertdialog'], [role='listbox']") !== null;

/** The sidebar's panel, the editor's left column, or the editor's Sheet: the chat in place, with no surface or motion of its own. */
const EMBEDDED_CLASS = "relative box-border flex size-full min-h-0 flex-col font-sans text-(--agent-rail-foreground)";

/**
 * The chat (spec 08): the project's chats as a list, and the open chat's transcript, pending
 * panels and the composer's Agent tray, behind one component that the sidebar, the floating
 * chat and the artifact editor all mount. In place (the sidebar, the editor) the open chat
 * covers the list and Back returns to it; floating, it is only ever the open chat.
 */
export const AgentRail = ({
  project,
  embedded,
  inSheet,
  filterTo,
  onLocate,
  onOpenEditor,
  onClose,
  motion,
  container = "panel",
  listOnly = false,
  conversationOpen = true,
  onConversation,
  onHeaderPointerDown,
  onMoveKey,
  style,
  children,
}: AgentRailProps) => {
  const engine = useEngine();
  const client = useChatClient(engine, project);
  const editor = useMaybeEditor();
  const ui = useRailUi(client);
  const onCanvas = !embedded && !inSheet;
  const floatingComposer = onCanvas && container === "composer";
  const floatingWindow = onCanvas && container === "window";
  const floating = floatingComposer || floatingWindow;
  const trayPart = useRef<HTMLDivElement | null>(null);
  const chats = useChats(client);
  const { statuses } = useProviders(client);
  const root = useRef<HTMLElement | null>(null);
  const conversation = useRef<HTMLDivElement | null>(null);
  /** The chat the delete confirmation is about: the open one from its header, any from its row menu. */
  const [deleting, setDeleting] = useState<string | null>(null);
  const [clearing, setClearing] = useState(false);
  const [renaming, setRenaming] = useState(false);
  /** Clear all's counts, taken when its confirmation opens and kept after, so the dialog's words hold still while it closes. */
  const [clearCounts, setClearCounts] = useState(() => clearAllChats([]));

  useEffect(() => {
    void client.loadProviders();
  }, [client]);

  // The editor's column opens on its list: the chat open on the canvas is not about this artifact.
  useEffect(() => {
    if (embedded || inSheet) client.setUi({ open: false });
  }, [client, embedded, inSheet]);

  const selectionKey = useValue(
    "selected artifacts",
    () => (filterTo ? filterTo.join(" ") : (editor?.getSelectedShapes() ?? []).filter((shape) => ARTIFACT_TYPES.has(shape.type)).map((shape) => shape.id).join(" ")),
    [editor, filterTo],
  );
  const selectedArtifacts = useMemo(() => (selectionKey === "" ? [] : selectionKey.split(" ")), [selectionKey]);
  const selectionLabel = filterTo ? "this artifact" : selectedArtifacts.length === 1 ? "the selected artifact" : "the selected artifacts";

  // New chat opens an empty chat: the next message starts it.
  const active = ui.chosen !== null && ui.chosen !== NEW_CHAT && chats.some((chat) => chat.id === ui.chosen) ? ui.chosen : null;
  const showsChat = floating || (!listOnly && ui.open);
  const showsList = !floating && !showsChat;
  const activeSummary = chats.find((chat) => chat.id === active);
  // The session's failure shows here only when the transcript cannot say it: a failed turn's reply already ends with it.
  const activeChat = useWatchedThread(client, active);
  const lastError = activeChat?.session?.lastError ?? null;
  const lastText = activeChat?.messages.at(-1)?.text ?? "";
  const sessionError = lastError !== null && lastError.trim() !== "" && !lastText.includes(lastError.trim()) && active !== null ? lastError : undefined;
  const [, setDismissals] = useState(0);
  const limit = activeChat ? usageLimitHit(activeChat) : undefined;
  // The error line is notices above the composer: the session's failure (dismissed for as
  // long as the app runs, t3code's), then what failed here (dismissed by clearing it).
  const notices: ComposerNotice[] = [
    ...(sessionError !== undefined && !dismissedSessionErrors.has(`${active}\u0000${sessionError}`)
      ? [
          {
            id: "session-error",
            variant: "error" as const,
            group: "environment" as const,
            icon: <CircleAlert />,
            title: sessionError,
            dismissLabel: "Dismiss error",
            onDismiss: () => {
              dismissedSessionErrors.add(`${active}\u0000${sessionError}`);
              setDismissals((count) => count + 1);
            },
          },
        ]
      : []),
    // t3code's usage-limit banner. Resume at reset and Snooze need t3code's server-side recovery worker and thread snooze, which spec 07 does not have.
    ...(limit !== undefined
      ? [
          {
            id: "usage-limit",
            variant: "warning" as const,
            icon: <Gauge />,
            title: "Usage limit reached",
            description: limit.resetsAt === undefined ? "Reset time unavailable; retry manually" : `Resets ${resetMoment(new Date(limit.resetsAt), new Date())}`,
          },
        ]
      : []),
    ...(ui.error !== undefined
      ? [{ id: "rail-error", variant: "error" as const, icon: <CircleAlert />, title: ui.error, dismissLabel: "Dismiss error", onDismiss: () => client.setUi({ error: undefined }) }]
      : []),
  ];
  const none = noProviderReady(statuses);
  const artifactsSelected = selectedArtifacts.length > 0;
  // Every chat of the project, not only the visible ones: Clear all ignores the selection filter.
  const clearAll = clearAllChats(chats);

  // Keys typed in the rail are the rail's: tldraw's canvas shortcuts never see them.
  useEffect(() => {
    const element = root.current;
    if (!element || !editor) return;
    const mark = (event: KeyboardEvent) => editor.markEventAsHandled(event);
    element.addEventListener("keydown", mark);
    element.addEventListener("keyup", mark);
    return () => {
      element.removeEventListener("keydown", mark);
      element.removeEventListener("keyup", mark);
    };
  }, [editor]);

  /** Opens a chat, or a new one: in place it covers the list; from a list whose chats open on the canvas, the list closes. */
  const openChat = (chosen: string) => {
    client.setUi({ chosen, open: true, collapsed: false, searchOpen: false });
    if (listOnly) sidebar.closeIf("agent");
  };
  const newChat = () => openChat(NEW_CHAT);
  const back = () => {
    setRenaming(false);
    client.setUi({ open: false, searchOpen: false });
  };
  const conversationToggle = (
    <Tip label={conversationOpen ? "Hide conversation" : "Show conversation"} side="top">
      <Button
        variant="ghost-muted"
        size="icon-sm"
        aria-label={conversationOpen ? "Hide conversation" : "Show conversation"}
        aria-pressed={conversationOpen}
        // A click leaves the keyboard where it was, so typing in the composer carries on.
        onMouseDown={(event) => event.preventDefault()}
        onClick={() => onConversation?.(!conversationOpen)}
      >
        {conversationOpen ? <ChevronDown aria-hidden /> : <MessagesSquare aria-hidden />}
      </Button>
    </Tip>
  );
  const title = activeSummary ? tabLabel(activeSummary) : "New chat";

  // In place, the keyboard follows the view: into the open chat's prompt, and back to the list.
  const view = showsList ? "list" : "chat";
  const lastView = useRef(view);
  useEffect(() => {
    if (floating || lastView.current === view) return;
    lastView.current = view;
    const frame = requestAnimationFrame(() => {
      const target = view === "chat" ? root.current?.querySelector<HTMLElement>("[data-agent-prompt]") : root.current?.querySelector<HTMLElement>("[data-chat-id][aria-current], [data-chat-id]");
      (target ?? root.current)?.focus();
    });
    return () => cancelAnimationFrame(frame);
  }, [view, floating]);

  return (
    <aside
      ref={(element) => {
        root.current = element;
        motion?.ref(element);
      }}
      aria-label="Agent"
      data-layout={onCanvas ? container : undefined}
      data-view={showsList ? "list" : "chat"}
      // A click outside a field focuses the rail, not the page, so a key typed next stays here and goes to the composer.
      tabIndex={-1}
      className={`${!onCanvas || container === "panel" ? EMBEDDED_CLASS : floatingWindow ? WINDOW_CLASS : COMPOSER_CLASS} outline-none`}
      data-state={motion?.state}
      style={style}
      data-embedded={embedded ? "" : undefined}
      onPointerDown={(event) => event.stopPropagation()}
      // tldraw copies and cuts the canvas selection from a listener on the document: stopped here, the chat's own text is what the clipboard gets.
      onCopy={(event) => event.stopPropagation()}
      onCut={(event) => event.stopPropagation()}
      onKeyDown={(event) => {
        // tldraw's shortcuts listen on the document: keys typed in the rail stop here.
        event.stopPropagation();
        const inside = root.current?.contains(event.target as Node) === true;
        // So the Sheet never hears Escape: the rail closes it, unless a menu of its own took the key.
        if (inSheet && event.key === "Escape" && !event.defaultPrevented && inside && showsList) onClose?.();
        const handle = event.target instanceof Element && event.target.closest("[data-panel-handle='move']") !== null;
        if (floatingWindow && handle && !event.defaultPrevented && onMoveKey?.(event.key, event.shiftKey)) event.preventDefault();
        // ProseMirror marks every Escape in the prompt as handled; the prompt's own menus stop theirs before they get here.
        const escape = event.key === "Escape" && (!event.defaultPrevented || (event.target instanceof Element && event.target.closest("[data-agent-prompt]") !== null));
        if (escape && inside && !keyInPopup(event.target)) {
          if (floatingComposer && conversationOpen) {
            event.preventDefault();
            // The conversation goes inert as it closes: the keyboard moves to the composer below it.
            if (!trayPart.current?.contains(event.target as Node)) trayPart.current?.querySelector<HTMLElement>("[data-agent-prompt]")?.focus();
            onConversation?.(false);
          } else if (floating) {
            event.preventDefault();
            onClose?.();
          } else if (showsChat && (!keyIsTaken(event.target) || (event.target instanceof Element && event.target.closest("[data-agent-prompt]") !== null))) {
            // In place, Escape outside a field, or in the prompt, goes back to the list.
            event.preventDefault();
            back();
          } else if (embedded && !event.defaultPrevented && !keyIsTaken(event.target)) {
            // The editor's own Escape listener never hears keys the rail stops, so the rail closes the editor itself.
            event.preventDefault();
            onClose?.();
          }
        }
        const command = platform() === "darwin" ? event.metaKey : event.ctrlKey;
        if (command && !event.shiftKey && event.key.toLowerCase() === "k" && !floating) {
          event.preventDefault();
          client.setUi({ open: false, searchOpen: true });
        }
      }}
      onKeyUp={(event) => event.stopPropagation()}
      onContextMenu={(event) => {
        // The canvas's own menu never opens over the rail; a text field keeps the browser's.
        event.stopPropagation();
        const target = event.target as HTMLElement;
        if (!target.closest("input, textarea, [contenteditable='true']")) event.preventDefault();
      }}
    >
      {showsList ? (
        <>
          <header className="flex h-12 shrink-0 items-center gap-1 pr-2 pl-3.5">
            <h2 className="m-0 flex-1 text-sm font-medium">Agent</h2>
            <Tip label="Search chats">
              <Button variant="ghost" size="icon-sm" aria-label="Search chats" onClick={() => client.setUi({ searchOpen: true })}>
                <Search aria-hidden />
                <HitArea />
              </Button>
            </Tip>
            <Tip label={artifactsSelected ? "New chat about the selected artifacts" : "New chat"}>
              <Button variant="ghost" size="icon-sm" aria-label="New chat" disabled={none} onClick={newChat}>
                <Plus aria-hidden />
                <HitArea />
              </Button>
            </Tip>
            {!embedded && (
              // aria-disabled, not disabled, so the tooltip can say why it does nothing.
              <Tip label={clearAll.tooltip}>
                <Button
                  variant="ghost"
                  size="icon-sm"
                  aria-label="Clear all chats"
                  aria-disabled={clearAll.disabled || undefined}
                  onClick={() => {
                    if (clearAll.disabled) return;
                    setClearCounts(clearAll);
                    setClearing(true);
                  }}
                >
                  <BrushCleaning aria-hidden />
                  <HitArea />
                </Button>
              </Tip>
            )}
            {inSheet && (
              <>
                <Separator orientation="vertical" className="mx-1 h-4" />
                <Tip label="Close">
                  <Button variant="ghost" size="icon-sm" aria-label="Close" onClick={onClose}>
                    <X aria-hidden />
                    <HitArea />
                  </Button>
                </Tip>
              </>
            )}
          </header>
          <div className="relative flex min-h-0 flex-1 flex-col">
            {ui.searchOpen && (
              <div className="relative h-9 shrink-0">
                <ThreadSearch client={client} chats={chats} onChoose={openChat} onClose={() => client.setUi({ searchOpen: false })} />
              </div>
            )}
            {none && statuses && <NoProvider client={client} />}
            <ChatList client={client} chats={chats} active={active} selected={selectedArtifacts} selectionLabel={selectionLabel} onOpen={openChat} onDelete={setDeleting} onNewChat={newChat} newChatDisabled={none} />
          </div>
        </>
      ) : (
        <>
          <div
            ref={conversation}
            className={floatingComposer ? CONVERSATION_CLASS : "contents"}
            data-testid={floatingComposer ? "agent-conversation" : undefined}
            data-state={floatingComposer ? (conversationOpen ? "open" : "closed") : undefined}
            inert={floatingComposer && !conversationOpen}
          >
            <header
              className={`flex h-12 shrink-0 items-center gap-1 pr-2 ${floating ? "pl-3.5" : "pl-1.5"} ${floatingWindow ? "cursor-grab touch-none select-none active:cursor-grabbing" : ""}`}
              onPointerDown={floatingWindow ? onHeaderPointerDown : undefined}
            >
              {floatingWindow && (
                <Tip label="Move (drag, or arrow keys; Shift resizes)">
                  <span
                    role="button"
                    tabIndex={0}
                    aria-label="Move agent"
                    aria-keyshortcuts="ArrowUp ArrowDown ArrowLeft ArrowRight Shift+ArrowUp Shift+ArrowDown Shift+ArrowLeft Shift+ArrowRight"
                    data-panel-handle="move"
                    className="-ml-2 flex h-6 w-4 shrink-0 items-center justify-center rounded-sm text-(--agent-rail-title-icon) outline-none focus-visible:ring-2 focus-visible:ring-(--agent-rail-docked-border)"
                  >
                    <GripVertical aria-hidden className="size-3.5" />
                  </span>
                </Tip>
              )}
              {!floating && (
                <Tip label="Back to chats (Esc)">
                  <Button variant="ghost" size="xs" aria-label="Back to chats" onClick={back}>
                    <ChevronLeft aria-hidden />
                    Chats
                  </Button>
                </Tip>
              )}
              {renaming && activeSummary ? (
                <RenameField client={client} chat={activeSummary} onDone={() => setRenaming(false)} />
              ) : (
                <h2 className="m-0 ml-1 min-w-0 flex-1 truncate text-sm font-medium" onDoubleClick={() => activeSummary && setRenaming(true)}>
                  {title}
                </h2>
              )}
              {activeSummary && <ChatStatus status={activeSummary.status === "running" ? "running" : undefined} />}
              {activeSummary && <ChatActions client={client} chat={activeSummary} onRename={() => setRenaming(true)} onDelete={() => setDeleting(activeSummary.id)} />}
              {floating && (
                <Tip label={artifactsSelected ? "New chat about the selected artifacts" : "New chat"}>
                  <Button variant="ghost" size="icon-sm" aria-label="New chat" disabled={none} onClick={newChat}>
                    <Plus aria-hidden />
                  </Button>
                </Tip>
              )}
              {floatingComposer && (
                <Tip label="Hide conversation (Esc)">
                  <Button variant="ghost" size="icon-sm" aria-label="Hide conversation" onClick={() => onConversation?.(false)}>
                    <ChevronDown aria-hidden />
                  </Button>
                </Tip>
              )}
              {floating && (
                <>
                  {/* Close stands apart, so reaching for it never lands on the chat's own actions. */}
                  <Separator orientation="vertical" className="mx-1 h-4" />
                  <Tip label={floatingWindow ? "Close (Esc)" : "Close"}>
                    <Button variant="ghost" size="icon-sm" aria-label="Close" onClick={onClose}>
                      <X aria-hidden />
                    </Button>
                  </Tip>
                </>
              )}
            </header>
            <div className="relative flex min-h-12 flex-1 flex-col overflow-hidden">
              {none && statuses ? (
                <NoProvider client={client} />
              ) : active ? (
                <Transcript client={client} chatId={active} embedded={embedded === true} {...(onLocate ? { onLocate } : {})} {...(onOpenEditor ? { onOpenEditor } : {})} />
              ) : (
                <div className="flex min-h-0 flex-1 flex-col p-3.5" data-testid="transcript">
                  <p className="m-0 mt-auto text-xs text-(--agent-rail-empty-chat)">{EMPTY_CHAT}</p>
                </div>
              )}
            </div>
            {ui.diff && activeChat && ui.diff.threadId === activeChat.id && (
              <Suspense fallback={null}>
                <DiffPanel key={activeChat.id} client={client} chat={activeChat} diff={ui.diff} />
              </Suspense>
            )}
          </div>
          <div ref={trayPart} className={floatingComposer ? FLOATING_TRAY_CLASS : embedded ? "flex min-h-0 flex-col" : TRAY_CLASS} data-testid={floatingComposer ? "agent-floating-composer" : undefined}>
            {activeChat?.outside === undefined ? (
              <AgentTray
                client={client}
                variant="rail"
                chatId={active}
                newChatTags={selectedArtifacts}
                dropTarget={floatingComposer ? trayPart : root}
                notices={notices}
                flush={embedded === true}
                {...(floatingComposer ? { leadingControl: conversationToggle, inline: true } : {})}
              />
            ) : (
              <div className="flex flex-col gap-1.5">
                <NoticeStack items={notices} />
                <div className="flex items-center gap-2 rounded-lg border border-(--agent-rail-outside-line-border) bg-(--agent-rail-outside-line-surface) px-3 py-2 text-sm" data-testid="outside-line">
                  <span className="min-w-0 flex-1 text-(--agent-rail-outside-line-foreground)">{`${activeChat.title} works from outside Unframed. Talk to it where it runs.`}</span>
                  <Button variant="outline" size="sm" onClick={newChat}>
                    New chat
                  </Button>
                </div>
              </div>
            )}
          </div>
        </>
      )}
      <ConfirmDialog
        open={deleting !== null}
        onOpenChange={(open) => !open && setDeleting(null)}
        title="Delete this chat?"
        description="The conversation is removed for good. What the agent changed on the canvas stays."
        actions={[
          {
            label: "Delete chat",
            destructive: true,
            onClick: () => {
              if (!deleting) return;
              if (deleting === active) client.setUi({ chosen: null, open: floating ? ui.open : false });
              client.dispatch({ type: "thread.delete", threadId: deleting }).catch((error: unknown) => client.reportError(error));
            },
          },
        ]}
      />
      <ConfirmDialog
        open={clearing}
        onOpenChange={setClearing}
        title="Clear all chats?"
        description={clearCounts.description}
        actions={[
          {
            label: clearCounts.action,
            destructive: true,
            onClick: () => {
              if (activeSummary && activeSummary.status !== "running") client.setUi({ chosen: null });
              const before = new Set(client.chats().map((chat) => chat.id));
              client.dispatch({ type: "project.chats.clear" }).then(
                // Counted from what the engine removed, which may differ from what the dialog counted.
                async ({ sequence }) => {
                  await client.shellReached(sequence);
                  const left = client.chats().filter((chat) => before.has(chat.id));
                  const notice = clearedNotice(before.size - left.length, left.filter((chat) => chat.status === "running").length);
                  showNotice(notice.title, "info", notice.description);
                },
                (error: unknown) => client.reportError(error),
              );
            },
          },
        ]}
      />
      {children}
    </aside>
  );
};
