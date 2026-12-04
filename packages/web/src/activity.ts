import type { ActivityEvent } from "@unframed/contracts";
import { featureOn } from "./features.ts";
import type { EngineConnection } from "./rpc/engine.ts";

export const WINDOW_ID = crypto.randomUUID();

const FLUSH_MS = 500;
const BATCH_SIZE = 25;
const QUEUE_MAX = 200;
const NAME_MAX = 60;

let engine: EngineConnection | undefined;
let project: string | undefined;
let queue: ActivityEvent[] = [];
let timer: ReturnType<typeof setTimeout> | undefined;

export const setActivityProject = (name: string | undefined): void => {
  project = name;
};

const flush = (): void => {
  clearTimeout(timer);
  timer = undefined;
  const events = queue;
  queue = [];
  if (events.length === 0 || engine === undefined || engine.state !== "open") return;
  void engine.call("activity.record", { window: WINDOW_ID, events }).catch(() => undefined);
};

export const activityOn = (): boolean => featureOn("activity-log");

export const recordActivity = (kind: string, fields: Record<string, unknown> = {}): void => {
  if (!activityOn()) return;
  const { project: named, ...rest } = fields;
  const of = typeof named === "string" ? named : project;
  const plain = Object.fromEntries(Object.entries(rest).filter(([, value]) => value !== undefined));
  queue.push({ at: new Date().toISOString(), kind, ...(of === undefined ? {} : { project: of }), fields: plain });
  if (queue.length > QUEUE_MAX) queue.splice(0, queue.length - QUEUE_MAX);
  if (queue.length >= BATCH_SIZE) flush();
  else if (timer === undefined) timer = setTimeout(flush, FLUSH_MS);
};

const ACTIONABLE = 'button, a[href], [role="button"], [role="menuitem"], [role="menuitemradio"], [role="menuitemcheckbox"], [role="tab"], [role="option"], [role="switch"], [role="checkbox"]';
const PRIVATE_TEXT = '[data-testid="chat-tabs"], [data-testid="agent-composer"], [data-testid="agent-tray"], [role="log"], .tl-shape';
const EDITABLE = 'input, textarea, select, [contenteditable=""], [contenteditable="true"]';

const shortText = (text: string | null | undefined): string | undefined => {
  const trimmed = (text ?? "").replace(/\s+/g, " ").trim();
  return trimmed === "" ? undefined : trimmed.length > NAME_MAX ? `${trimmed.slice(0, NAME_MAX)}…` : trimmed;
};

const actionName = (element: Element): string | undefined => {
  const label = shortText(element.getAttribute("aria-label"));
  const role = element.getAttribute("role") ?? element.tagName.toLowerCase();
  if (element.closest(PRIVATE_TEXT) !== null) return role === "button" || role === "a" ? label : undefined;
  return label ?? shortText(element.textContent);
};

const where = (element: Element): string | undefined => {
  if (element.closest('[data-testid="context-menu"]') !== null) return "context-menu";
  if (element.closest('[data-testid="selection-toolbar"]') !== null) return "selection-toolbar";
  if (element.closest('[role="menu"]') !== null) return "menu";
  if (element.closest('[role="dialog"]') !== null) return "dialog";
  return undefined;
};

const onClick = (event: MouseEvent): void => {
  const element = event.target instanceof Element ? event.target.closest(ACTIONABLE) : null;
  if (element === null) return;
  recordActivity("ui.action", {
    name: actionName(element),
    role: element.getAttribute("role") ?? element.tagName.toLowerCase(),
    testid: element.closest("[data-testid]")?.getAttribute("data-testid") ?? undefined,
    in: where(element),
    disabled: element.getAttribute("aria-disabled") === "true" || (element as HTMLButtonElement).disabled === true ? true : undefined,
  });
};

const onKey = (event: KeyboardEvent): void => {
  if (event.target instanceof Element && event.target.closest(EDITABLE) !== null) return;
  const chord = event.metaKey || event.ctrlKey || event.altKey;
  if (!chord && event.key.length === 1) return;
  if (["Shift", "Meta", "Control", "Alt", "CapsLock", "Tab"].includes(event.key)) return;
  const keys = [event.metaKey ? "Meta" : "", event.ctrlKey ? "Control" : "", event.altKey ? "Alt" : "", event.shiftKey && chord ? "Shift" : "", event.key].filter((part) => part !== "");
  recordActivity("ui.key", { key: keys.join("+") });
};

const stackOf = (error: unknown): string | undefined =>
  error instanceof Error && error.stack !== undefined ? error.stack.split("\n").slice(0, 6).join("\n") : undefined;

const onError = (event: ErrorEvent): void => {
  recordActivity("window.error", { error: event.message, location: event.filename === "" ? undefined : `${event.filename}:${event.lineno}:${event.colno}`, stack: stackOf(event.error) });
};

const onRejection = (event: PromiseRejectionEvent): void => {
  const reason: unknown = event.reason;
  recordActivity("window.rejection", { error: reason instanceof Error ? reason.message : String(reason), stack: stackOf(reason) });
};

const onFocus = (): void => recordActivity("window.focus");
const onBlur = (): void => recordActivity("window.blur");
const onVisibility = (): void => {
  recordActivity("window.visibility", { state: document.visibilityState });
  if (document.visibilityState === "hidden") flush();
};

export const installActivity = (connection: EngineConnection): (() => void) => {
  engine = connection;
  const stopState = connection.onStateChange((state) => {
    recordActivity("engine.connection", { state });
    if (state === "open") flush();
  });
  window.addEventListener("click", onClick, true);
  window.addEventListener("keydown", onKey, true);
  window.addEventListener("error", onError);
  window.addEventListener("unhandledrejection", onRejection);
  window.addEventListener("focus", onFocus);
  window.addEventListener("blur", onBlur);
  window.addEventListener("pagehide", flush);
  document.addEventListener("visibilitychange", onVisibility);
  return () => {
    stopState();
    window.removeEventListener("click", onClick, true);
    window.removeEventListener("keydown", onKey, true);
    window.removeEventListener("error", onError);
    window.removeEventListener("unhandledrejection", onRejection);
    window.removeEventListener("focus", onFocus);
    window.removeEventListener("blur", onBlur);
    window.removeEventListener("pagehide", flush);
    document.removeEventListener("visibilitychange", onVisibility);
    flush();
    if (engine === connection) engine = undefined;
  };
};

export const recordWindowOpen = (device: boolean): void =>
  recordActivity("window.open", {
    client: device ? "device" : "mac",
    width: window.innerWidth,
    height: window.innerHeight,
    dpr: window.devicePixelRatio,
    appearance: window.matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light",
  });
