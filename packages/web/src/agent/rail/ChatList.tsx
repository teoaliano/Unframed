import type { ChatSummary } from "@unframed/contracts";
import { CHAT_TITLE_MAX, chatAge, chatListSections, chatWaits, linkedArtifacts, shapeKind, tabLabel, tabTooltip, type RecapShape } from "@unframed/domain";
import { Check, CircleAlert, Ellipsis, MessagesSquare, Pencil, Plus, Trash2, Unlink } from "lucide-react";
import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from "react";
import { useValue } from "tldraw";
import { Button } from "~/components/ui/button";
import { Input } from "~/components/ui/input";
import { Menu, MenuItem, MenuPopup, MenuSeparator, MenuSub, MenuSubPopup, MenuSubTrigger, MenuTrigger } from "~/components/ui/menu";
import { Spinner } from "~/components/ui/spinner";
import { Switch } from "~/components/ui/switch";
import { useMaybeCanvasDoc } from "../../canvas/doc.ts";
import { Tip } from "../../chrome/ui.tsx";
import { showUndo } from "../../toasts.tsx";
import { KIND_ICONS } from "../composer/chips.tsx";
import type { ChatClient } from "../store.ts";

type RowStatus = "running" | "waiting" | "finished" | "failed";

const stateKey = (chat: ChatSummary) => `${chat.status}:${chat.turnCount}`;

const seenByClient = new WeakMap<ChatClient, Map<string, string>>();
const seenFor = (client: ChatClient): Map<string, string> => {
  let seen = seenByClient.get(client);
  if (!seen) {
    seen = new Map();
    seenByClient.set(client, seen);
  }
  return seen;
};

/**
 * A running chat shows a spinner and one that waits for the person a dot. A chat that finished
 * or failed since it was last viewed shows a checkmark or a warning until the person opens it;
 * the open chat counts as viewed.
 */
const statusOf = (chat: ChatSummary, active: string | null, seen: ReadonlyMap<string, string>): RowStatus | undefined => {
  if (chatWaits(chat)) return "waiting";
  if (chat.status === "running") return "running";
  if (chat.id === active) return undefined;
  const known = seen.get(chat.id);
  if (known === undefined || known === stateKey(chat)) return undefined;
  return chat.status === "failed" ? "failed" : "finished";
};

const STATUS_LABEL: Record<RowStatus, string> = { running: "Running", waiting: "Waiting for you", finished: "Finished", failed: "Failed" };

export const ChatStatus = ({ status }: { readonly status: RowStatus | undefined }) => {
  if (status === undefined) return null;
  return (
    <span role="img" aria-label={STATUS_LABEL[status]} data-testid="chat-status" data-status={status} className="inline-flex size-3.5 shrink-0 items-center justify-center">
      {status === "running" && <Spinner size="sm" aria-hidden />}
      {status === "waiting" && <span aria-hidden className="size-2 rounded-full bg-(--chat-list-row-preview-waiting)" />}
      {status === "finished" && <Check aria-hidden className="size-3.5 text-(--chat-list-status-finished)" />}
      {status === "failed" && <CircleAlert aria-hidden className="size-3.5 text-(--chat-list-status-failed)" />}
    </span>
  );
};

const text = (value: unknown): string | undefined => (typeof value === "string" ? value : undefined);

/**
 * Detach, in a chat's menu: unlinks one page or motion from the chat. One linked artifact is
 * one item; several open a submenu to pick from. Only artifacts still on the canvas show.
 */
const DetachItems = ({ client, chat }: { readonly client: ChatClient; readonly chat: ChatSummary }) => {
  const doc = useMaybeCanvasDoc();
  const key = useValue(
    "linked artifacts",
    () =>
      JSON.stringify(
        chat.tags.flatMap((id): RecapShape[] => {
          const shape = doc?.shape(id);
          if (!shape) return [];
          const props = shape.props as Record<string, unknown>;
          const title = text(props.title);
          const fileName = text(props.fileName);
          return [{ id: shape.id, kind: shapeKind(shape.type), ...(title !== undefined ? { title } : {}), ...(fileName !== undefined ? { fileName } : {}) }];
        }),
      ),
    [doc, chat.tags],
  );
  const linked = useMemo(() => linkedArtifacts(chat.tags, JSON.parse(key) as RecapShape[]), [chat.tags, key]);
  const report = (error: unknown) => client.reportError(error);
  const detach = (artifact: { readonly id: string; readonly label: string }) =>
    client.dispatch({ type: "thread.tags.remove", threadId: chat.id, ids: [artifact.id] }).then(
      () => showUndo(`Detached from ${artifact.label}`, () => client.dispatch({ type: "thread.tags.add", threadId: chat.id, ids: [artifact.id] }).catch(report)),
      report,
    );
  if (linked.length === 0) return null;
  if (linked.length === 1) {
    const only = linked[0]!;
    return (
      <MenuItem onClick={() => detach(only)}>
        <Unlink aria-hidden />
        <Tip label={only.label} side="right">
          <span className="min-w-0 truncate">Detach from {only.label}</span>
        </Tip>
      </MenuItem>
    );
  }
  return (
    <MenuSub>
      <MenuSubTrigger>
        <Unlink aria-hidden />
        Detach from
      </MenuSubTrigger>
      <MenuSubPopup className="max-w-(--chat-list-menu-width)" aria-label="Detach from">
        {linked.map((artifact) => {
          const Icon = KIND_ICONS[artifact.kind as keyof typeof KIND_ICONS];
          return (
            <MenuItem key={artifact.id} onClick={() => detach(artifact)}>
              {Icon && <Icon aria-hidden />}
              <Tip label={artifact.label} side="right">
                <span className="min-w-0 truncate">{artifact.label}</span>
              </Tip>
            </MenuItem>
          );
        })}
      </MenuSubPopup>
    </MenuSub>
  );
};

/** Rename, Detach and Delete for one chat: the chat's row menu, and the open chat's header menu. */
export const ChatActions = ({
  client,
  chat,
  onRename,
  onDelete,
}: {
  readonly client: ChatClient;
  readonly chat: ChatSummary;
  readonly onRename: () => void;
  readonly onDelete: () => void;
}) => (
  <Menu modal={false}>
    <Tip label="Chat actions">
      <MenuTrigger render={<Button variant="ghost" size="icon-xs" />} aria-label={`${tabLabel(chat)} actions`}>
        <Ellipsis aria-hidden />
      </MenuTrigger>
    </Tip>
    <MenuPopup side="bottom" align="end" sideOffset={4} className="max-w-(--chat-list-menu-width)" finalFocus={() => false}>
      <MenuItem onClick={onRename}>
        <Pencil aria-hidden />
        Rename
      </MenuItem>
      <DetachItems client={client} chat={chat} />
      <MenuSeparator />
      <MenuItem variant="destructive" disabled={chat.status === "running"} onClick={onDelete}>
        <Trash2 aria-hidden />
        Delete
      </MenuItem>
    </MenuPopup>
  </Menu>
);

/** A chat's name as a field, committed on Enter or blur and abandoned on Escape. */
export const RenameField = ({ client, chat, onDone }: { readonly client: ChatClient; readonly chat: ChatSummary; readonly onDone: () => void }) => {
  const [value, setValue] = useState(chat.title);
  const abandoned = useRef(false);
  return (
    <Input
      size="compact"
      className="min-w-0 flex-1"
      aria-label="Rename chat"
      maxLength={CHAT_TITLE_MAX}
      value={value}
      placeholder={tabLabel({ ...chat, title: "" })}
      autoFocus
      onFocus={(event) => event.currentTarget.select()}
      onChange={(event) => setValue(event.currentTarget.value)}
      onPointerDown={(event) => event.stopPropagation()}
      onClick={(event) => event.stopPropagation()}
      onKeyDown={(event) => {
        event.stopPropagation();
        if (event.key === "Enter") {
          event.preventDefault();
          event.currentTarget.blur();
        } else if (event.key === "Escape") {
          event.preventDefault();
          abandoned.current = true;
          event.currentTarget.blur();
        }
      }}
      onBlur={() => {
        onDone();
        if (abandoned.current || value.trim() === chat.title.trim()) return;
        client.dispatch({ type: "thread.meta.update", threadId: chat.id, title: value }).catch((error: unknown) => client.reportError(error));
      }}
    />
  );
};

/** Ticks once a minute, so the list's ages and day sections move on. */
const useNow = (): Date => {
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    const timer = setInterval(() => setNow(new Date()), 60_000);
    return () => clearInterval(timer);
  }, []);
  return now;
};

export interface ChatListProps {
  readonly client: ChatClient;
  readonly chats: ReadonlyArray<ChatSummary>;
  /** The open chat, highlighted in the list and counted as viewed. */
  readonly active: string | null;
  /** The selected artifacts, for the selection filter. */
  readonly selected: ReadonlyArray<string>;
  /** What the filter's switch says it narrows to. */
  readonly selectionLabel: string;
  readonly onOpen: (id: string) => void;
  readonly onDelete: (id: string) => void;
  readonly onNewChat: () => void;
  readonly newChatDisabled: boolean;
}

/**
 * Every chat of the project as a list: the ones running or waiting for the person first, then
 * by the day they last moved. With artifacts selected, a switch (on by default, and on again
 * whenever the selection changes) narrows the list to the chats on them.
 */
export const ChatList = ({ client, chats, active, selected, selectionLabel, onOpen, onDelete, onNewChat, newChatDisabled }: ChatListProps) => {
  const now = useNow();
  const seen = seenFor(client);
  const switchId = useId();
  const selectionKey = selected.join(" ");
  const [onSelection, setOnSelection] = useState(true);
  const [renaming, setRenaming] = useState<string>();
  const [warm, setWarm] = useState<ReadonlySet<string>>(() => new Set());
  const [touch] = useState(() => window.matchMedia("(pointer: coarse)").matches);
  const [keyboard, setKeyboard] = useState(false);
  const warmUp = (id: string) => setWarm((rows) => (rows.has(id) ? rows : new Set(rows).add(id)));
  useEffect(() => setOnSelection(true), [selectionKey]);
  useLayoutEffect(() => {
    for (const chat of chats) if (!seen.has(chat.id) || chat.id === active) seen.set(chat.id, stateKey(chat));
  }, [chats, active, seen]);
  const filtering = selected.length > 0;
  const sections = useMemo(() => chatListSections({ chats, selected, onSelection, now }), [chats, selected, onSelection, now]);
  const lastId = sections.at(-1)?.chats.at(-1)?.id;
  return (
    <div className="flex min-h-0 flex-1 flex-col" data-testid="chat-list">
      {filtering && (
        <div className="flex shrink-0 items-center gap-2 px-3.5 pb-2">
          <Switch id={switchId} size="sm" checked={onSelection} onCheckedChange={setOnSelection} />
          <label htmlFor={switchId} className="min-w-0 flex-1 cursor-pointer truncate text-xs text-(--chat-list-filter-foreground)">
            Only chats on {selectionLabel}
          </label>
        </div>
      )}
      <div className="min-h-0 flex-1 overflow-y-auto px-1.5 pb-3" onFocus={(event) => event.target.matches(":focus-visible") && setKeyboard(true)}>
        {chats.length === 0 && (
          <div data-testid="chat-list-empty" className="flex min-h-full flex-col items-center justify-center gap-1 px-6 pb-12 text-center">
            <MessagesSquare aria-hidden className="mb-2 size-6 text-(--chat-list-empty-state-icon)" />
            <p className="m-0 text-sm font-medium text-(--chat-list-empty-state-title)">No chats yet</p>
            <p className="m-0 max-w-64 text-xs text-(--chat-list-empty-state-description)">
              Ask the agent about the board, or tell it what to make or change. Select shapes first to start the chat on them.
            </p>
            <Button className="mt-3" variant="outline" size="xs" disabled={newChatDisabled} onClick={onNewChat}>
              <Plus aria-hidden /> New chat
            </Button>
          </div>
        )}
        {chats.length > 0 && sections.length === 0 && (
          <div className="grid justify-items-start gap-2 px-2 py-3">
            <p className="m-0 text-xs text-(--chat-list-empty)">No chats on {selectionLabel} yet. A new chat starts on it.</p>
            <Button variant="outline" size="xs" onClick={() => setOnSelection(false)}>
              Show all chats
            </Button>
          </div>
        )}
        {sections.map(({ section, chats: listed }) => (
          <section key={section} aria-label={section} className="mt-2 first:mt-0">
            <h3 className="m-0 px-2 pt-1 pb-1 text-2xs font-medium tracking-wide text-(--chat-list-section-label) uppercase">{section}</h3>
            <ul className="m-0 list-none p-0">
              {listed.map((chat) => {
                const status = statusOf(chat, active, seen);
                const waits = status === "waiting";
                return (
                  <li key={chat.id} className="group/row relative" onPointerEnter={() => warmUp(chat.id)} onFocus={() => warmUp(chat.id)}>
                    {renaming === chat.id ? (
                      <div className="flex items-center px-1 py-1.5">
                        <RenameField client={client} chat={chat} onDone={() => setRenaming(undefined)} />
                      </div>
                    ) : (
                      <>
                        <Tip label={tabTooltip(chat)} side="right">
                          {/* oxlint-disable-next-line react/forbid-elements -- a two-line list row with a preview, not a kit button */}
                          <button
                            type="button"
                            data-chat-id={chat.id}
                            aria-current={chat.id === active ? "true" : undefined}
                            onClick={() => onOpen(chat.id)}
                            className="grid w-full cursor-pointer grid-cols-[minmax(0,1fr)_auto] items-center gap-x-2 rounded-md py-2 pr-9 pl-2 text-left outline-none [transition:background-color_120ms_ease-out] hover:bg-(--chat-list-row-surface-hover) focus-visible:ring-2 focus-visible:ring-(--border-focus) aria-[current]:bg-(--chat-list-row-surface-active)"
                          >
                            <span className="min-w-0 truncate text-sm text-(--chat-list-row-title)">{tabLabel(chat)}</span>
                            <span className="flex items-center gap-1.5 text-2xs text-(--chat-list-row-meta) tabular-nums">
                              <ChatStatus status={status} />
                              {status !== "running" && chatAge(chat.updatedAt, now)}
                            </span>
                            <span className={`col-span-2 mt-0.5 min-w-0 truncate text-xs ${waits ? "text-(--chat-list-row-preview-waiting)" : "text-(--chat-list-row-preview)"}`}>
                              {waits ? (chat.hasPendingApproval ? "Waiting for your approval" : "Waiting for your answer") : chat.preview.replace(/\s+/g, " ").trim()}
                            </span>
                          </button>
                        </Tip>
                        <span className="absolute top-2 right-1.5 opacity-0 group-focus-within/row:opacity-100 group-hover/row:opacity-100 has-data-[popup-open]:opacity-100 pointer-coarse:opacity-100">
                          {(touch || keyboard || chat.id === lastId || warm.has(chat.id)) && <ChatActions client={client} chat={chat} onRename={() => setRenaming(chat.id)} onDelete={() => onDelete(chat.id)} />}
                        </span>
                      </>
                    )}
                  </li>
                );
              })}
            </ul>
          </section>
        ))}
      </div>
    </div>
  );
};
