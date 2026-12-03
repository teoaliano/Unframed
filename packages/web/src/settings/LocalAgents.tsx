/** The settings dialog's Local agents section (spec 10): provider statuses, command paths, the send shortcut, the follow-up choice and the chat layout. */
import type { AgentProvider, ProviderStatus, ProviderStatuses } from "@unframed/contracts";
import { CLAUDE_EFFORTS, defaultEffortOf, defaultModelOf, type AgentDefaults, type ChatLayout, type Effort, type SendShortcut } from "@unframed/domain";
import { useId } from "react";
import { Button } from "~/components/ui/button";
import { Input } from "~/components/ui/input";
import { Label } from "~/components/ui/label";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "~/components/ui/select";
import { Spinner } from "~/components/ui/spinner";
import { Switch } from "~/components/ui/switch";
import { effortLabel } from "../agent/composer/pickers.tsx";
import { platform } from "../canvas/platform.ts";
import { linkClass, SectionHeading } from "./fields.tsx";

export const FOLLOW_UP_KEY = "agent.followUp";
export const SEND_SHORTCUT_KEY = "agent.sendShortcut";
/** Off unless set, as t3code ships it: plan mode, its toggle, `/plan`, `/default` and Shift+Tab (spec 08). */
export const PLAN_MODE_KEY = "agent.planMode";
export const CHAT_LAYOUT_KEY = "agent.chatLayout";
export type FollowUp = "queue" | "steer";

const FOLLOW_UPS: ReadonlyArray<{ readonly value: FollowUp; readonly label: string; readonly hint: string }> = [
  { value: "queue", label: "Queue", hint: "Wait for the running turn, then send" },
  { value: "steer", label: "Steer", hint: "Send into the running turn" },
];

const CHAT_LAYOUT_OPTIONS: ReadonlyArray<{ readonly value: ChatLayout; readonly label: string; readonly hint: string }> = [
  { value: "panel", label: "Side panel", hint: "In the sidebar, over the list of chats" },
  { value: "composer", label: "Floating composer", hint: "Composer at the bottom center, conversation opens above it" },
  { value: "window", label: "Floating window", hint: "A movable, resizable window, like Parameters" },
];

const sendShortcuts = (): ReadonlyArray<{ readonly value: SendShortcut; readonly label: string }> => {
  const chord = platform() === "darwin" ? "⌘Enter" : "Ctrl+Enter";
  return [
    { value: "enter", label: "Enter" },
    { value: "mod-enter-multiline", label: `${chord} for multiline prompts` },
    { value: "mod-enter", label: `${chord} always` },
  ];
};

/** What a status line says: `ready` with what is known about the sign-in, else the provider's own message. */
export const statusText = (status: ProviderStatus): string => {
  if (status.status !== "ready") return status.message ?? status.status;
  const known = [status.version, status.auth?.plan, status.auth?.email].filter((part): part is string => typeof part === "string" && part !== "");
  return ["ready", ...known].join(" · ");
};

const Provider = ({
  name,
  status,
  checking,
  path,
  placeholder,
  onPath,
}: {
  readonly name: string;
  readonly status: ProviderStatus | undefined;
  readonly checking: boolean;
  readonly path: string;
  readonly placeholder: string;
  readonly onPath: (path: string) => void;
}) => {
  const dot = status === undefined ? "bg-(--settings-dialog-provider-dot-indicator)" : status.status === "ready" ? "bg-(--settings-dialog-provider-dot-indicator-active)" : "bg-(--settings-dialog-provider-dot-indicator-invalid)";
  const text = status === undefined ? (checking ? "checking…" : "not checked yet") : statusText(status);
  return (
    <div className="flex flex-col gap-1.5" data-provider={name}>
      <div className="flex min-w-0 items-center gap-2 text-sm">
        <span className={`size-1.5 shrink-0 rounded-full ${dot}`} data-testid="provider-dot" data-state={status?.status ?? "unchecked"} aria-hidden />
        <span className="font-medium text-(--settings-dialog-foreground)">{name}</span>
        <span className="min-w-0 text-(--settings-dialog-description)" data-testid="provider-status">
          {text}
        </span>
        {status?.status === "not_installed" && status.install !== "" && (
          <a href={status.install} target="_blank" rel="noreferrer" className={`${linkClass} shrink-0 text-xs`}>
            How to install
          </a>
        )}
      </div>
      <Input aria-label={`${name} command or path`} placeholder={placeholder} font="mono" spellCheck={false} autoComplete="off" value={path} onChange={(event) => onPath(event.target.value)} />
    </div>
  );
};

const ProviderDefaults = ({ provider, name, status, defaults, onDefaults }: { readonly provider: AgentProvider; readonly name: string; readonly status: ProviderStatus | undefined; readonly defaults: AgentDefaults; readonly onDefaults: (value: AgentDefaults) => void }) => {
  const modelId = useId();
  const effortId = useId();
  const rows = status?.status === "ready" ? (status.models ?? []).map((row) => ({ ...row, efforts: [...row.efforts] })) : [];
  if (rows.length === 0) return null;
  const chosen = defaults[provider];
  const model = defaultModelOf(rows, chosen);
  const row = rows.find((each) => each.id === model);
  const efforts = (row?.efforts ?? []).filter((level): level is Effort => (CLAUDE_EFFORTS as ReadonlyArray<string>).includes(level));
  const effort = defaultEffortOf(row, chosen?.effort);
  const ordered = [...rows.filter((each) => !each.legacy), ...rows.filter((each) => each.legacy)];
  const choose = (next: { readonly model?: string; readonly effort?: Effort }) => onDefaults({ ...defaults, [provider]: { ...chosen, ...next } });
  return (
    <div className="grid grid-cols-2 gap-3" role="group" aria-label={`${name} defaults`}>
      <div className="flex min-w-0 flex-col gap-1.5">
        <Label id={modelId} render={<span />}>
          Default model
        </Label>
        <Select value={model ?? ""} onValueChange={(value) => value && choose({ model: value })}>
          <SelectTrigger aria-labelledby={modelId}>
            <SelectValue>{row?.name ?? model}</SelectValue>
          </SelectTrigger>
          <SelectPopup alignItemWithTrigger={false}>
            {ordered.map((each) => (
              <SelectItem key={each.id} value={each.id}>
                {each.name}
              </SelectItem>
            ))}
          </SelectPopup>
        </Select>
      </div>
      {efforts.length > 0 && effort !== undefined && (
        <div className="flex min-w-0 flex-col gap-1.5">
          <Label id={effortId} render={<span />}>
            Default reasoning
          </Label>
          <Select value={effort} onValueChange={(value) => value && choose({ effort: value as Effort })}>
            <SelectTrigger aria-labelledby={effortId}>
              <SelectValue>{effortLabel(effort)}</SelectValue>
            </SelectTrigger>
            <SelectPopup alignItemWithTrigger={false}>
              {efforts.map((level) => (
                <SelectItem key={level} value={level}>
                  {effortLabel(level)}
                </SelectItem>
              ))}
            </SelectPopup>
          </Select>
        </div>
      )}
    </div>
  );
};

export interface LocalAgentsProps {
  readonly statuses: ProviderStatuses | undefined;
  readonly checking: boolean;
  readonly onCheckAgain: () => void;
  readonly claudePath: string;
  readonly codexPath: string;
  readonly claudeConfigDir: string;
  readonly onChange: (field: "claudePath" | "codexPath" | "claudeConfigDir", value: string) => void;
  readonly defaults: AgentDefaults;
  readonly onDefaults: (value: AgentDefaults) => void;
  readonly sendShortcut: SendShortcut;
  readonly onSendShortcut: (value: SendShortcut) => void;
  readonly followUp: FollowUp;
  readonly onFollowUp: (value: FollowUp) => void;
  readonly chatLayout: ChatLayout;
  readonly onChatLayout: (value: ChatLayout) => void;
  readonly planMode: boolean;
  readonly onPlanMode: (value: boolean) => void;
}

export const LocalAgents = (props: LocalAgentsProps) => {
  const configId = useId();
  const sendShortcutId = useId();
  const followUpId = useId();
  const planModeId = useId();
  const chatLayoutId = useId();
  return (
    <section className="flex flex-col gap-3" aria-label="Local agents">
      <SectionHeading
        end={
          <Button variant="ghost" size="xs" aria-busy={props.checking || undefined} disabled={props.checking} onClick={props.onCheckAgain}>
            {props.checking && <Spinner aria-hidden />}
            Check again
          </Button>
        }
      >
        Local agents
      </SectionHeading>
      <p className="m-0 text-xs text-(--settings-dialog-description)">
        Claude Code or Codex installed and signed in on this Mac lets the agent run on your own plan. Nothing here is sent to OpenRouter.
      </p>
      <Provider
        name="Claude"
        status={props.statuses?.claude}
        checking={props.checking}
        path={props.claudePath}
        placeholder="claude (found on PATH)"
        onPath={(value) => props.onChange("claudePath", value)}
      />
      <ProviderDefaults provider="claude" name="Claude" status={props.statuses?.claude} defaults={props.defaults} onDefaults={props.onDefaults} />
      <Provider
        name="Codex"
        status={props.statuses?.codex}
        checking={props.checking}
        path={props.codexPath}
        placeholder="codex (found on PATH)"
        onPath={(value) => props.onChange("codexPath", value)}
      />
      <ProviderDefaults provider="codex" name="Codex" status={props.statuses?.codex} defaults={props.defaults} onDefaults={props.onDefaults} />
      <div className="flex flex-col gap-1.5">
        <Label htmlFor={configId}>Claude config folder (optional)</Label>
        <Input
          id={configId}
          placeholder="Leave empty for the default ~/.claude"
          font="mono"
          spellCheck={false}
          autoComplete="off"
          value={props.claudeConfigDir}
          onChange={(event) => props.onChange("claudeConfigDir", event.target.value)}
        />
      </div>
      <div className="flex flex-col gap-1.5">
        <Label id={sendShortcutId} render={<span />}>
          Send shortcut
        </Label>
        <Select value={props.sendShortcut} onValueChange={(value) => value && props.onSendShortcut(value as SendShortcut)}>
          <SelectTrigger aria-labelledby={sendShortcutId}>
            <SelectValue>{sendShortcuts().find((option) => option.value === props.sendShortcut)?.label}</SelectValue>
          </SelectTrigger>
          <SelectPopup alignItemWithTrigger={false}>
            {sendShortcuts().map((option) => (
              <SelectItem key={option.value} value={option.value}>
                {option.label}
              </SelectItem>
            ))}
          </SelectPopup>
        </Select>
      </div>
      <div className="flex flex-col gap-1.5">
        <Label id={followUpId} render={<span />}>
          Follow-up behavior
        </Label>
        <Select value={props.followUp} onValueChange={(value) => value && props.onFollowUp(value as FollowUp)}>
          <SelectTrigger aria-labelledby={followUpId}>
            <SelectValue>{FOLLOW_UPS.find((option) => option.value === props.followUp)?.label}</SelectValue>
          </SelectTrigger>
          <SelectPopup alignItemWithTrigger={false}>
            {FOLLOW_UPS.map((option) => (
              <SelectItem key={option.value} value={option.value}>
                <span className="flex flex-col">
                  <span>{option.label}</span>
                  <span className="text-xs text-(--settings-dialog-description)">{option.hint}</span>
                </span>
              </SelectItem>
            ))}
          </SelectPopup>
        </Select>
      </div>
      <div className="flex flex-col gap-1.5">
        <Label id={chatLayoutId} render={<span />}>
          Agent chat layout
        </Label>
        <Select value={props.chatLayout} onValueChange={(value) => value && props.onChatLayout(value as ChatLayout)}>
          <SelectTrigger aria-labelledby={chatLayoutId}>
            <SelectValue>{CHAT_LAYOUT_OPTIONS.find((option) => option.value === props.chatLayout)?.label}</SelectValue>
          </SelectTrigger>
          <SelectPopup alignItemWithTrigger={false}>
            {CHAT_LAYOUT_OPTIONS.map((option) => (
              <SelectItem key={option.value} value={option.value}>
                <span className="flex flex-col">
                  <span>{option.label}</span>
                  <span className="text-xs text-(--settings-dialog-description)">{option.hint}</span>
                </span>
              </SelectItem>
            ))}
          </SelectPopup>
        </Select>
      </div>
      <div className="flex items-center justify-between gap-4">
        <div className="flex flex-col gap-0.5">
          <Label htmlFor={planModeId}>Plan mode (legacy)</Label>
          <span className="text-xs text-(--settings-dialog-description)">Restore Build/Plan, /plan, /default, and Shift+Tab. Off uses build mode.</span>
        </div>
        <Switch id={planModeId} checked={props.planMode} onCheckedChange={props.onPlanMode} />
      </div>
    </section>
  );
};
