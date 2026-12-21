import { activityLabel, agentShapeId, resetMoment, roomShapeId, ROLL_BACK_LEAD, rollBackSummary, SETUP_PLACED, shapeLabel, buildTimeline, type TimelineBlock, type TimelineTurn, formatWorkDuration, revertSkipLine, type Chat, type ChatActivity, type ChatMessage, type ChatTurn } from "@unframed/domain";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { Brain, ChevronDown, ChevronRight, Undo2 } from "lucide-react";
import type { TLShapeId } from "tldraw";
import { useCanvasReader } from "../../canvas/reader.ts";
import { Badge } from "~/components/ui/badge";
import { Button, InlineButton } from "~/components/ui/button";
import { describeShape } from "../composer/chips.tsx";
import { ConfirmDialog, type ConfirmAction, type ConfirmList } from "../ConfirmDialog.tsx";
import { providerName } from "../providers.ts";
import { Chevron, Disclosure, IconSlot, OPENED_ROW_DETAIL_CLASS, WorkEntries } from "./WorkLog.tsx";
import { messageOf, useWatchedThread, type ChatClient } from "../store.ts";
import { ChatMarkdown } from "./ChatMarkdown.tsx";
import { PlanCard } from "./PlanCard.tsx";
import { RecapCard } from "./RecapCard.tsx";
import { record } from "../record.ts";
import { SetupCard } from "../../repositories/SetupCard.tsx";
import { useEngine } from "../../context.ts";
import { useFeature } from "../../features.ts";
import type { CodeChange } from "@unframed/contracts";

export const EMPTY_CHAT = "Ask about what is on the canvas, or say what should change or be made. Whatever is selected comes with the message as context.";

const SCROLLER_CLASS = "flex min-h-0 flex-1 flex-col gap-3.5 overflow-y-auto px-3.5 pt-3.5 pb-2.5 text-sm leading-6";

const REASONING_BODY_CLASS = `${OPENED_ROW_DETAIL_CLASS} max-h-96 overflow-auto text-sm whitespace-pre-wrap text-(--work-log-reasoning-body) select-text`;

const COLLAPSE_CHARACTERS = 600;
const COLLAPSE_LINES = 8;

const AUTHOR_CLASS = "mb-1 text-xs font-medium";

const UserMessage = ({ message, running, onEdit }: { readonly message: ChatMessage; readonly running: boolean; readonly onEdit: (restoreCanvas: boolean) => void }) => {
  const [confirming, setConfirming] = useState(false);
  const long = message.text.length > COLLAPSE_CHARACTERS || message.text.split("\n").length > COLLAPSE_LINES;
  const [open, setOpen] = useState(false);
  const selected = (message.context?.selection.length ?? 0) + (message.context?.elements?.length ?? 0);
  return (
    <article className="group flex flex-col items-end gap-1" data-role="user" data-message-id={message.id}>
      <div className="relative max-w-[80%] min-w-0 rounded-2xl bg-(--user-message-surface) p-3 text-(--user-message-foreground)" data-testid="message-bubble">
        <header className={`${AUTHOR_CLASS} text-(--user-message-author)`}>
          You{selected > 0 && <span>{` · ${selected} selected`}</span>}
        </header>
        {(message.attachments?.length ?? 0) > 0 && (
          <div className="mb-2 flex flex-wrap gap-1" role="list" aria-label="Attachments">
            {message.attachments!.map((attachment) => (
              <Badge key={attachment.id} variant="outline" size="lg" className="max-w-full" role="listitem" data-chip={attachment.kind}>
                <span className="truncate">{attachment.name}</span>
              </Badge>
            ))}
          </div>
        )}
        <div className="text-sm leading-6 whitespace-pre-wrap break-words data-collapsed:line-clamp-8" data-testid="message-text" data-collapsed={long && !open ? "" : undefined}>
          {message.text}
        </div>
        {long && (
          <p className="m-0 mt-1.5 text-xs">
            <InlineButton tone="muted" onClick={() => setOpen(!open)}>
              {open ? "Show less" : "Show full message"}
            </InlineButton>
          </p>
        )}
      </div>
      <div className="flex max-w-[80%] items-center justify-end opacity-0 transition-opacity duration-200 group-hover:opacity-100 focus-within:opacity-100 pointer-coarse:opacity-100">
        <Button variant="ghost" size="xs" disabled={running || message.turnId === null} onClick={() => setConfirming(true)}>
          <Undo2 aria-hidden />
          Edit from here
        </Button>
      </div>
      <ConfirmDialog
        open={confirming}
        onOpenChange={setConfirming}
        title="Edit from here?"
        description="Rewind chat to before this message. Your prompt and attachments return to the composer."
        actions={[
          { label: "Revert canvas changes too", destructive: true, onClick: () => onEdit(true) },
          { label: "Revert and keep changes", onClick: () => onEdit(false) },
        ]}
      />
    </article>
  );
};

interface TranscriptProps {
  readonly client: ChatClient;
  readonly chatId: string;
  readonly embedded: boolean;
  readonly onLocate?: (shapeId: string) => void;
  readonly onOpenEditor?: (shapeId: string) => void;
}

const OutsideNote = ({ activities, latestTurn }: { readonly activities: Chat["activities"]; readonly latestTurn: Chat["latestTurn"] }) => {
  const last = [...activities].reverse().find((activity) => activity.kind === "outside.disconnected" || activity.kind === "outside.session-ended");
  if (!last) return null;
  if (last.kind === "outside.session-ended" && latestTurn !== null && latestTurn.requestedAt > last.createdAt) return null;
  const text = last.kind === "outside.disconnected" ? "Disconnected. This connection was revoked in Settings." : "This session ended.";
  return <p className="m-0 text-xs text-(--transcript-notice-foreground)" data-testid="outside-note">{text}</p>;
};

const NO_ACTIVITIES: ReadonlyArray<ChatActivity> = [];

const sameItems = <A,>(a: ReadonlyArray<A>, b: ReadonlyArray<A>) => a.length === b.length && a.every((item, index) => item === b[index]);

const useTurnActivities = (activities: ReadonlyArray<ChatActivity> | undefined): ReadonlyMap<string, ReadonlyArray<ChatActivity>> => {
  const previous = useRef<ReadonlyMap<string, ReadonlyArray<ChatActivity>>>(new Map());
  return useMemo(() => {
    const grouped = new Map<string, ChatActivity[]>();
    for (const activity of activities ?? []) {
      if (activity.turnId === null) continue;
      const slice = grouped.get(activity.turnId);
      if (slice === undefined) grouped.set(activity.turnId, [activity]);
      else slice.push(activity);
    }
    const slices = new Map<string, ReadonlyArray<ChatActivity>>();
    for (const [turnId, slice] of grouped) {
      const before = previous.current.get(turnId);
      slices.set(turnId, before !== undefined && sameItems(before, slice) ? before : slice);
    }
    previous.current = slices;
    return slices;
  }, [activities]);
};

interface RollingBack {
  readonly id: string;
  readonly turn: number;
  readonly files: ReadonlyArray<CodeChange> | "checking" | { readonly failed: string };
}

const FILES_TO_ROLL_BACK = "Files to roll back";

const rollBackDialogOf = (
  rollingBack: RollingBack | null,
  rollBack: () => void,
): { title: string; description: string; list?: ConfirmList; note?: string; actions: ReadonlyArray<ConfirmAction> } => {
  const action = (disabled: boolean): ConfirmAction[] => [{ label: "Roll back", destructive: true, disabled, onClick: rollBack }];
  const files = rollingBack?.files ?? "checking";
  if (files === "checking") return { title: "Roll back the code?", description: ROLL_BACK_LEAD, list: { label: FILES_TO_ROLL_BACK, pending: "Checking which files this turn changed…" }, actions: action(true) };
  if ("failed" in files) return { title: "Could not check the code", description: "Unframed could not read what this turn changed, so nothing was rolled back.", note: files.failed, actions: [] };
  const summary = rollBackSummary(files);
  if (summary.files.length === 0) return { title: "Nothing to roll back", description: summary.lead, actions: [] };
  return {
    title: "Roll back the code?",
    description: summary.lead,
    list: { label: FILES_TO_ROLL_BACK, items: summary.files },
    ...(summary.kept === "" ? {} : { note: summary.kept }),
    actions: action(false),
  };
};

export const Transcript = ({ client, chatId, embedded, onLocate, onOpenEditor }: TranscriptProps) => {
  const chat = useWatchedThread(client, chatId);
  const editor = useCanvasReader();
  const engine = useEngine();
  const repositoriesOn = useFeature("repositories");
  const [rollingBack, setRollingBack] = useState<RollingBack | null>(null);
  const [rollBackOpen, setRollBackOpen] = useState(false);
  const latestRollBackAsk = useRef(0);
  const running = chat?.latestTurn?.state === "running";
  const turnActivities = useTurnActivities(chat?.activities);
  const opened = useRef({ onLocate, onOpenEditor });
  useLayoutEffect(() => {
    opened.current = { onLocate, onOpenEditor };
  });
  const locate = useCallback((id: string) => opened.current.onLocate?.(id), []);
  const openEditor = useCallback((id: string) => opened.current.onOpenEditor?.(id), []);
  const labelOf = useCallback((id: string) => (editor && describeShape(editor, id)?.label) ?? agentShapeId(id), [editor]);
  const revertTurn = useCallback(
    (turn: ChatTurn) => {
      client.setUi({ error: undefined });
      void client.dispatch({ type: "thread.turn.revert", threadId: chatId, turnCount: turn.turnCount }).catch((error: unknown) => client.reportError(error));
    },
    [client, chatId],
  );
  const rollBackTo = useCallback(
    (turn: ChatTurn, instance: string) => {
      client.setUi({ error: undefined });
      const ask = ++latestRollBackAsk.current;
      const target = { id: instance, turn: turn.turnCount };
      setRollingBack({ ...target, files: "checking" });
      setRollBackOpen(true);
      engine.call("instances.checkpointChanges", { project: client.project, id: instance, chat: chatId, turn: turn.turnCount }).then(
        ({ files }) => {
          if (latestRollBackAsk.current === ask) setRollingBack({ ...target, files });
        },
        (error: unknown) => {
          if (latestRollBackAsk.current === ask) setRollingBack({ ...target, files: { failed: messageOf(error) } });
        },
      );
    },
    [client, chatId, engine],
  );
  const diffTurn = useCallback((turn: ChatTurn, shapeId?: string) => client.setUi({ diff: { threadId: chatId, turnCount: turn.turnCount, ...(shapeId ? { shapeId } : {}) } }), [client, chatId]);
  const diffAll = useCallback(() => client.setUi({ diff: { threadId: chatId, turnCount: "all" } }), [client, chatId]);

  const seenRewinds = useRef<Set<string> | undefined>(undefined);
  useEffect(() => {
    if (!chat) return;
    const rewinds = chat.activities.filter((activity) => activity.kind === "checkpoint.reverted");
    if (!seenRewinds.current) {
      seenRewinds.current = new Set(rewinds.map((activity) => activity.id));
      return;
    }
    for (const activity of rewinds) {
      if (seenRewinds.current.has(activity.id)) continue;
      seenRewinds.current.add(activity.id);
      const payload = activity.payload as { restored?: string[]; skipped?: Array<{ id: string; by: "person" | "another chat" | "a later turn" }> };
      const line = revertSkipLine(
        (payload.skipped ?? []).map((shape) => ({ label: (editor && describeShape(editor, shape.id)?.label) ?? agentShapeId(shape.id), by: shape.by })),
        payload.restored?.length ?? 0,
      );
      if (line) client.setUi({ error: line });
    }
  }, [chat, client, editor]);

  const edit = (message: ChatMessage, restoreCanvas: boolean) => {
    const turn = chat?.turns.find((known) => known.turnId === message.turnId);
    if (!chat || !turn) return;
    client.setUi({ error: undefined });
    client
      .dispatch({ type: "thread.checkpoint.revert", threadId: chat.id, turnCount: turn.turnCount - 1, restoreCanvas })
      .then(() => client.handOff(chat.id, { text: message.text, selection: message.context?.selection ?? [], attachments: message.attachments ?? [] }))
      .catch((error: unknown) => client.reportError(error));
  };
  const scroller = useRef<HTMLDivElement>(null);
  const following = useRef(true);
  const [pill, setPill] = useState(false);
  const lastUser = [...(chat?.messages ?? [])].reverse().find((message) => message.role === "user")?.id;
  const anchored = useRef<string | undefined>(undefined);
  useLayoutEffect(() => {
    const element = scroller.current;
    if (!element || !chat) return;
    if (anchored.current !== undefined && lastUser !== anchored.current) {
      const sent = element.querySelector<HTMLElement>(`[data-message-id="${CSS.escape(lastUser ?? "")}"]`);
      if (sent) element.scrollTop = Math.max(0, sent.offsetTop - 12);
      following.current = true;
    } else if (following.current) {
      element.scrollTop = element.scrollHeight;
    }
    anchored.current = lastUser;
  });
  const hasChat = chat !== undefined;
  const seenHeight = useRef(0);
  useEffect(() => {
    const element = scroller.current;
    if (!element) return;
    const observer = new ResizeObserver(() => {
      seenHeight.current = element.clientHeight;
      if (following.current) element.scrollTop = element.scrollHeight;
    });
    observer.observe(element);
    return () => observer.disconnect();
  }, [hasChat]);
  const onScroll = () => {
    const element = scroller.current;
    if (!element) return;
    const fromEnd = element.scrollHeight - element.scrollTop - element.clientHeight;
    if (following.current && seenHeight.current !== 0 && element.clientHeight !== seenHeight.current) {
      const resized = Math.abs(element.clientHeight - seenHeight.current);
      seenHeight.current = element.clientHeight;
      if (fromEnd <= resized + 40) {
        element.scrollTop = element.scrollHeight;
        return;
      }
    }
    following.current = fromEnd <= 40;
    setPill(!following.current);
  };

  if (!chat) return <div className={SCROLLER_CLASS} data-testid="transcript" />;
  const author = chat.modelSelection.provider === "outside" ? "Outside Unframed" : providerName(chat.modelSelection.provider);
  const timeline = buildTimeline(chat, { titleOf: (id) => (editor ? shapeLabel((editor.getShape(roomShapeId(id) as TLShapeId)?.props ?? {}) as Record<string, unknown>) : undefined) });
  const latest = chat.latestTurn;
  const streaming = chat.messages.some((message) => message.streaming && message.role === "assistant" && message.turnId === latest?.turnId);
  const assistant = (message: ChatMessage) => (
    <article key={message.id} className="relative min-w-0 px-1 py-0.5" data-role="assistant" data-message-id={message.id} data-streaming={message.streaming ? "" : undefined}>
      <header className={`${AUTHOR_CLASS} text-(--assistant-message-author)`}>{author}</header>
      {message.text === "" && !message.streaming ? <p className="m-0 text-sm text-(--assistant-message-empty)">(empty response)</p> : <ChatMarkdown text={message.text} />}
    </article>
  );
  const newestChanged = Math.max(-1, ...chat.turns.filter((turn) => (turn.files?.length ?? 0) > 0).map((turn) => turn.turnCount));
  const recap = (turn: ChatTurn) => (
    <RecapCard
      key={`recap:${turn.turnId}`}
      editor={editor}
      turn={turn}
      activities={turnActivities.get(turn.turnId) ?? NO_ACTIVITIES}
      running={running}
      offersAllChanges={turn.turnCount === newestChanged}
      labelOf={labelOf}
      onRevert={revertTurn}
      onRollBack={repositoriesOn ? rollBackTo : undefined}
      onDiff={diffTurn}
      onDiffAll={diffAll}
      onLocate={embedded || onLocate === undefined ? undefined : locate}
      onOpenEditor={onOpenEditor === undefined ? undefined : openEditor}
    />
  );
  const block = (item: TimelineBlock) => {
    if (item.kind === "work") return <WorkEntries key={item.id} entries={item.entries} />;
    if (item.kind === "retry") return <RetryLine key={item.activity.id} payload={item.activity.payload} />;
    if (item.kind === "plan") return <PlanCard key={item.plan.id} plan={item.plan.planMarkdown} />;
    const { message } = item;
    if (message.role === "user") return <UserMessage key={message.id} message={message} running={running} onEdit={(restoreCanvas) => edit(message, restoreCanvas)} />;
    if (message.role === "reasoning") return <Reasoning key={message.id} message={message} />;
    return assistant(message);
  };
  const settledBlocks = (turn: TimelineTurn) => {
    const users = turn.blocks.filter((item) => item.kind === "message" && item.message.role === "user");
    const folded = turn.blocks.filter((item) => item.kind === "work" || (item.kind === "message" && item.message.role === "reasoning"));
    const said = turn.blocks.filter((item) => (item.kind === "message" && item.message.role === "assistant") || item.kind === "retry" || item.kind === "plan");
    return [
      ...users.map(block),
      folded.length > 0 && turn.turn && (
        <WorkedFor key="worked-for" turn={turn.turn}>
          {folded.map(block)}
        </WorkedFor>
      ),
      ...said.map(block),
    ];
  };
  const rollBackDialog = rollBackDialogOf(rollingBack, () => {
    if (rollingBack !== null) void engine.call("instances.rollBack", { project: client.project, id: rollingBack.id, chat: chat.id, turn: rollingBack.turn }).catch((error: unknown) => client.reportError(error));
  });
  return (
    <div className="relative flex min-h-0 flex-1 flex-col">
      <div ref={scroller} className={SCROLLER_CLASS} data-scrolls="true" data-testid="transcript" onScroll={onScroll}>
        {timeline.map((turn) => (
          <div key={turn.key} className="flex flex-col gap-2.5">
            {turn.settled ? settledBlocks(turn) : turn.blocks.map(block)}
            {turn.turn && recap(turn.turn)}
          </div>
        ))}
        <SetupCard project={client.project} chat={chat} />
        <ConfirmDialog open={rollBackOpen} onOpenChange={setRollBackOpen} pinnedTop {...rollBackDialog} />
        <PlacedLine chat={chat} />
        <LimitLine chat={chat} />
        {running && !streaming && latest && (
          <ActivityLine label={chat.outside === undefined ? activityLabel(chat.activities, latest.turnId) : "Working from outside Unframed…"} since={latest.startedAt ?? latest.requestedAt} />
        )}
        {chat.outside !== undefined && <OutsideNote activities={chat.activities} latestTurn={chat.latestTurn} />}
        {chat.messages.length === 0 && <p className="m-0 mt-auto text-xs text-(--agent-rail-empty-chat)">{EMPTY_CHAT}</p>}
      </div>
      {pill && (
        <Button
          variant="glass"
          size="xs"
          className="absolute bottom-2 left-1/2 z-10 -translate-x-1/2"
          onClick={() => {
            const element = scroller.current;
            if (element) element.scrollTop = element.scrollHeight;
            following.current = true;
            setPill(false);
          }}
        >
          <ChevronDown aria-hidden />
          Scroll to end
        </Button>
      )}
    </div>
  );
};

const Reasoning = ({ message }: { readonly message: ChatMessage }) => {
  const [open, setOpen] = useState(false);
  return (
    <div className="flex flex-col" data-testid="reasoning">
      <Disclosure open={open} onToggle={() => setOpen(!open)}>
        <IconSlot>
          <Brain aria-hidden className="size-4 shrink-0 opacity-70" />
        </IconSlot>
        <span className="min-w-0 flex-1 truncate text-(--work-log-label)">{message.streaming ? "Thinking" : "Thought"}</span>
        <Chevron open={open} />
      </Disclosure>
      {open && <p className={REASONING_BODY_CLASS}>{message.text}</p>}
    </div>
  );
};

const WorkedFor = ({ turn, children }: { readonly turn: ChatTurn; readonly children: ReactNode }) => {
  const [open, setOpen] = useState(false);
  const started = Date.parse(turn.startedAt ?? turn.requestedAt);
  const ended = Date.parse(turn.completedAt ?? turn.startedAt ?? turn.requestedAt);
  const took = formatWorkDuration(Math.max(0, ended - started));
  return (
    <div className="flex flex-col" data-testid="worked-for">
      <div className="flex items-center gap-1 border-b border-(--worked-for-border)/(--worked-for-border-opacity) pt-1 pb-2">
        <Disclosure
          open={open}
          onToggle={() => setOpen(!open)}
          className="flex cursor-pointer select-none items-center gap-1 rounded-md px-1 text-sm leading-6 text-(--worked-for-foreground) tabular-nums transition-colors hover:text-(--worked-for-foreground-hover) focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-(--worked-for-ring-focus)/(--worked-for-ring-focus-opacity)"
        >
          <span>{turn.state === "interrupted" ? `You stopped after ${took}` : `Worked for ${took}`}</span>
          {open ? <ChevronDown aria-hidden className="size-3.5" /> : <ChevronRight aria-hidden className="size-3.5" />}
        </Disclosure>
      </div>
      {open && <div className="flex flex-col gap-px pt-1">{children}</div>}
    </div>
  );
};

const NOTICE_CLASS = "m-0 px-1 text-sm leading-6 text-(--transcript-notice-foreground)";

const retrySentence = (payload: unknown): string => {
  const p = record(payload);
  const status = typeof p.status === "number" || (typeof p.status === "string" && p.status !== "") ? ` (${String(p.status)})` : "";
  const wait = typeof p.delayMs === "number" && p.delayMs > 0 ? ` in ${Math.round(p.delayMs / 1000)}s` : "";
  const of = typeof p.maxRetries === "number" ? ` of ${p.maxRetries}` : "";
  return `The API is busy${status}, retrying${wait}. Attempt ${String(p.attempt ?? 1)}${of}…`;
};

const RetryLine = ({ payload }: { readonly payload: unknown }) => (
  <p className={NOTICE_CLASS} data-testid="retry-line">
    {retrySentence(payload)}
  </p>
);

const resetTime = (resetsAt: unknown): string | undefined => {
  if (typeof resetsAt !== "string" || Number.isNaN(Date.parse(resetsAt))) return undefined;
  return resetMoment(new Date(resetsAt), new Date());
};

const LimitLine = ({ chat }: { readonly chat: Chat }) => {
  const latest = chat.latestTurn;
  const notice = [...chat.activities].reverse().find((activity) => activity.kind === "rate-limit");
  if (!notice || !latest || notice.turnId !== latest.turnId) return null;
  const p = record(notice.payload);
  const time = resetTime(p.resetsAt);
  if (p.status === "rejected") {
    return (
      <p className="m-0 px-1 text-sm leading-6 text-(--transcript-notice-limit-foreground)" data-kind="limit" data-testid="limit-line">
        {time === undefined ? "You have hit a usage limit." : `You have hit a usage limit. It resets ${time}.`}
      </p>
    );
  }
  return null;
};

const PlacedLine = ({ chat }: { readonly chat: Chat }) => {
  const placed = [...chat.activities].reverse().find((activity) => activity.kind === SETUP_PLACED);
  if (!placed) return null;
  return (
    <p className={NOTICE_CLASS} data-testid="placed-line">
      {placed.summary}
    </p>
  );
};

const ActivityLine = ({ label, since }: { readonly label: string; readonly since: string }) => (
  <p className="m-0 px-1 text-sm leading-6 text-(--transcript-notice-foreground) tabular-nums" data-testid="activity-line">
    {label}
    <Elapsed since={since} />
  </p>
);

const Elapsed = ({ since }: { readonly since: string }) => {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, []);
  const seconds = Math.floor((now - Date.parse(since)) / 1000);
  if (!(seconds >= 10)) return null;
  return <span className="tabular-nums">{` ${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`}</span>;
};
