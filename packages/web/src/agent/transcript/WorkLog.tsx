import { formatWorkDuration, type SubagentRow, type WorkEntry, type WorkGroup, type WorkRow } from "@unframed/domain";
import { Ban, Check, ChevronRight, CircleAlert, Layers, LoaderCircle, Square, Users } from "lucide-react";
import { useState, type ReactNode } from "react";
import { Collapsible, CollapsibleTrigger } from "~/components/ui/collapsible";

const TIMELINE_ROW_CLASS =
  "group/timeline-row relative flex min-h-6 w-full min-w-0 select-none items-center gap-1.5 rounded-md px-0.5 py-0.5 text-left text-sm leading-6 transition-colors duration-150";
const TOGGLE_CLASS = "cursor-pointer hover:bg-(--work-log-row-surface-hover)/(--work-log-row-surface-hover-opacity) focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-(--work-log-ring-focus)/(--work-log-ring-focus-opacity)";
const TIMELINE_TOGGLE_ROW_CLASS =
  "group/timeline-row relative flex min-h-6 w-full min-w-0 select-none items-center gap-1.5 rounded-md px-0.5 py-0.5 text-left text-sm leading-6 transition-colors duration-150 cursor-pointer hover:bg-(--work-log-row-surface-hover)/(--work-log-row-surface-hover-opacity) focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-(--work-log-ring-focus)/(--work-log-ring-focus-opacity)";

export const Disclosure = ({
  open,
  onToggle,
  className = TIMELINE_TOGGLE_ROW_CLASS,
  testId,
  children,
}: {
  readonly open: boolean;
  readonly onToggle: () => void;
  readonly className?: string;
  readonly testId?: string;
  readonly children: ReactNode;
}) => (
  <Collapsible open={open} onOpenChange={onToggle} className="contents">
    <CollapsibleTrigger className={className} data-testid={testId}>
      {children}
    </CollapsibleTrigger>
  </Collapsible>
);

export const Chevron = ({ open, hidden = false }: { readonly open: boolean; readonly hidden?: boolean }) => (
  <span className={hidden ? "invisible flex size-4 shrink-0 items-center justify-center" : "flex size-4 shrink-0 items-center justify-center"} aria-hidden>
    <ChevronRight className={open ? "size-3 shrink-0 rotate-90 text-(--work-log-chevron) opacity-70 transition-transform duration-200 motion-reduce:transition-none" : "size-3 shrink-0 text-(--work-log-chevron) opacity-70 transition-transform duration-200 motion-reduce:transition-none"} />
  </span>
);

export const IconSlot = ({ children, tone = "muted" }: { readonly children: ReactNode; readonly tone?: "muted" | "error" }) => (
  <span className={tone === "error" ? "flex size-6 shrink-0 items-center justify-center text-(--work-log-failed-icon)" : "flex size-6 shrink-0 items-center justify-center text-(--work-log-icon)"}>{children}</span>
);

const OPENED_ROW_DETAIL_CLASS = "ms-7 mt-1 mb-1 cursor-default rounded-md bg-(--work-log-body-surface)/(--work-log-body-surface-opacity) px-3 py-2";

const StateIcon = ({ state, tone }: { readonly state: WorkRow["state"]; readonly tone: WorkRow["tone"] }) => {
  if (tone === "error" || state === "failed") return <CircleAlert aria-label="Failed" className="size-4 shrink-0" />;
  if (state === "inProgress") return <LoaderCircle aria-label="In progress" className="size-4 shrink-0 animate-spin" />;
  if (state === "declined") return <Ban aria-label="Declined" className="size-4 shrink-0" />;
  if (state === "stopped") return <Square aria-label="Stopped" className="size-3.5 shrink-0" />;
  return <Check aria-label="Completed" className="size-4 shrink-0" />;
};

export const WorkRowView = ({ row }: { readonly row: WorkRow }) => {
  const [open, setOpen] = useState(false);
  const expandable = row.command !== undefined || row.detail !== undefined || (row.changedFiles?.length ?? 0) > 1 || row.image !== undefined;
  const failed = row.tone === "error" || row.state === "failed";
  const head = (
    <>
      <IconSlot tone={failed ? "error" : "muted"}>
        <StateIcon state={row.state} tone={row.tone} />
      </IconSlot>
      <span className={failed ? "min-w-0 flex-1 truncate font-medium text-(--work-log-failed-label)" : "min-w-0 flex-1 truncate text-(--work-log-label)"} data-testid="work-row-label">
        {row.label}
      </span>
      <Chevron open={open} hidden={!expandable} />
    </>
  );
  return (
    <div className="flex flex-col" data-state={row.state} data-tone={row.tone} data-testid="work-row">
      {expandable ? (
        <Disclosure open={open} onToggle={() => setOpen(!open)}>
          {head}
        </Disclosure>
      ) : (
        <div className={TIMELINE_ROW_CLASS}>{head}</div>
      )}
      {open && (
        <div className={OPENED_ROW_DETAIL_CLASS} data-testid="work-row-body">
          {row.command !== undefined && (
            <pre className="m-0 max-h-64 overflow-auto font-mono text-2xs leading-4.5 whitespace-pre-wrap break-words text-(--work-log-body-command) select-text" data-testid="work-row-command">
              {row.command}
            </pre>
          )}
          {row.detail !== undefined && <p className="m-0 text-xs whitespace-pre-wrap text-(--work-log-body-detail)">{row.detail}</p>}
          {(row.changedFiles?.length ?? 0) > 1 && (
            <ul className="m-0 list-none p-0 font-mono text-2xs leading-4.5 text-(--work-log-body-command)">
              {row.changedFiles!.map((file) => (
                <li key={file}>{file}</li>
              ))}
            </ul>
          )}
          {row.image !== undefined && <p className="m-0 text-xs whitespace-pre-wrap text-(--work-log-body-detail)">{row.image}</p>}
        </div>
      )}
    </div>
  );
};

const FoldedCallsView = ({ group }: { readonly group: WorkGroup }) => {
  const [open, setOpen] = useState(false);
  return (
    <div className="flex flex-col" data-testid="work-group">
      <Disclosure open={open} onToggle={() => setOpen(!open)}>
        <IconSlot>
          <Layers className="size-4 shrink-0" aria-hidden />
        </IconSlot>
        <span className="min-w-0 flex-1 truncate text-(--work-log-label)">{group.summary}</span>
        <Chevron open={open} />
      </Disclosure>
      {open && (
        <div className="flex flex-col gap-px ps-3">
          {group.rows.map((row) => (
            <WorkRowView key={row.id} row={row} />
          ))}
        </div>
      )}
    </div>
  );
};

const SubagentSpawnView = ({ entry }: { readonly entry: SubagentRow }) => {
  const [open, setOpen] = useState(false);
  return (
    <div className="flex flex-col" data-testid="subagents">
      <Disclosure open={open} onToggle={() => setOpen(!open)}>
        <IconSlot>
          <Users className="size-4 shrink-0" aria-hidden />
        </IconSlot>
        <span className="min-w-0 flex-1 truncate text-(--work-log-label)">{entry.label}</span>
        <span className="shrink-0 text-xs text-(--work-log-status) tabular-nums">{entry.status}</span>
        <Chevron open={open} />
      </Disclosure>
      {open && (
        <ul className={`${OPENED_ROW_DETAIL_CLASS} m-0 flex list-none flex-col gap-1 text-xs text-(--work-log-status)`}>
          {entry.tasks.map((task) => (
            <li key={task.taskId} className="flex min-h-5 items-center gap-1.5" data-state={task.state}>
              <span className="flex size-4 shrink-0 items-center justify-center text-(--work-log-icon)">
                <StateIcon state={task.state === "working" ? "inProgress" : task.state} tone="tool" />
              </span>
              <span className="min-w-0 flex-1 truncate text-(--work-log-label)">{task.title}</span>
              <span className="shrink-0 tabular-nums">
                {task.state === "working" ? "working" : task.state}
                {task.durationMs !== undefined ? ` · ${formatWorkDuration(task.durationMs)}` : ""}
              </span>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
};

export const WorkEntries = ({ entries }: { readonly entries: ReadonlyArray<WorkEntry> }) => (
  <section className="-mx-1 flex flex-col gap-px px-1 py-0.5" aria-label="Activity">
    {entries.map((entry) =>
      entry.kind === "group" ? <FoldedCallsView key={entry.id} group={entry} /> : entry.kind === "subagents" ? <SubagentSpawnView key={entry.id} entry={entry} /> : <WorkRowView key={entry.id} row={entry} />,
    )}
  </section>
);

export { OPENED_ROW_DETAIL_CLASS };
