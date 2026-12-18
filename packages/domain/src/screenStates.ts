import { settableCookie } from "./instanceProxy.ts";
import { takeUnframedParams } from "./mockRuntime.ts";
import { normaliseRoute } from "./screens.ts";
import { SCREEN_STEP_ACTIONS, type ScreenMock, type ScreenSeed, type ScreenStep, type ScreenTarget } from "@unframed/contracts";

export const SCREEN_STEPS_MAX = 50;
export const SCREEN_MOCKS_MAX = 50;
export const MOCK_DELAY_MAX = 60_000;
export const SCREEN_SEED_MAX = 50;

export const NO_TARGET = "name the target by its role and name (button Generate), by its visible text, or as a last resort by a CSS selector.";

type Checked<K extends string, V> = { readonly [key in K]: V } | { readonly error: string };

const record = (value: unknown): Record<string, unknown> | undefined => (typeof value === "object" && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : undefined);

const filled = (value: unknown): string | undefined => (typeof value === "string" && value.trim() !== "" ? value.trim() : undefined);

export const checkTarget = (value: unknown): ScreenTarget | undefined => {
  const raw = record(value);
  if (raw === undefined) return undefined;
  const role = filled(raw.role);
  const name = filled(raw.name);
  const text = filled(raw.text);
  const selector = filled(raw.selector);
  if (role === undefined && text === undefined && selector === undefined) return undefined;
  return { ...(role === undefined ? {} : { role }), ...(role !== undefined && name !== undefined ? { name } : {}), ...(text === undefined ? {} : { text }), ...(selector === undefined ? {} : { selector }) };
};

const checkStep = (value: unknown): ScreenStep | string => {
  const raw = record(value) ?? {};
  const action = raw.action;
  if (typeof action !== "string" || !(SCREEN_STEP_ACTIONS as ReadonlyArray<string>).includes(action)) return `the action is one of ${SCREEN_STEP_ACTIONS.join(", ")}.`;
  if (action === "press") {
    const key = filled(raw.key);
    if (key === undefined) return "a press step needs a key, such as Enter or Escape.";
    if (raw.target === undefined) return { action, key };
    const target = checkTarget(raw.target);
    return target === undefined ? NO_TARGET : { action, key, target };
  }
  const target = checkTarget(raw.target);
  if (target === undefined) return NO_TARGET;
  if (action === "type") {
    if (typeof raw.text !== "string") return "a type step needs the text to type.";
    return { action, target, text: raw.text };
  }
  return { action: action as "click" | "hover" | "wait" | "scroll", target };
};

export const checkSteps = (value: unknown): Checked<"steps", ReadonlyArray<ScreenStep>> => {
  if (value === undefined || value === null) return { steps: [] };
  if (!Array.isArray(value)) return { error: "Steps are a list." };
  if (value.length > SCREEN_STEPS_MAX) return { error: `A state takes at most ${SCREEN_STEPS_MAX} steps.` };
  const steps: ScreenStep[] = [];
  for (const [index, raw] of value.entries()) {
    const step = checkStep(raw);
    if (typeof step === "string") return { error: `Step ${index + 1}: ${step}` };
    steps.push(step);
  }
  return { steps };
};

const METHOD = /^[A-Za-z]{3,10}$/;

const checkMock = (value: unknown): ScreenMock | string => {
  const raw = record(value) ?? {};
  const url = filled(raw.url);
  if (url === undefined) return "name the request's URL pattern, such as /api/items or https://api.example.com/*.";
  let method: string | undefined;
  if (raw.method !== undefined) {
    if (typeof raw.method !== "string" || !METHOD.test(raw.method.trim())) return "the method is an HTTP method such as GET or POST.";
    method = raw.method.trim().toUpperCase();
  }
  const head = { ...(method === undefined ? {} : { method }), url };
  if (raw.fail === true) return { ...head, fail: true };
  const status = raw.status ?? 200;
  if (typeof status !== "number" || !Number.isInteger(status) || status < 200 || status > 599) return "the status is a number from 200 to 599.";
  const delay = raw.delay ?? 0;
  if (typeof delay !== "number" || !Number.isFinite(delay) || delay < 0 || delay > MOCK_DELAY_MAX) return `the delay is a number of milliseconds from 0 to ${MOCK_DELAY_MAX}.`;
  const headers: Record<string, string> = {};
  for (const [name, header] of Object.entries(record(raw.headers) ?? {})) if (typeof header === "string") headers[name.toLowerCase()] = header;
  let body = "";
  if (typeof raw.body === "string") body = raw.body;
  else if (raw.body !== undefined) {
    body = JSON.stringify(raw.body);
    headers["content-type"] ??= "application/json";
  }
  return { ...head, status, headers, body, delay: Math.round(delay) };
};

export const checkMocks = (value: unknown): Checked<"mocks", ReadonlyArray<ScreenMock>> => {
  if (value === undefined || value === null) return { mocks: [] };
  if (!Array.isArray(value)) return { error: "Mocks are a list." };
  if (value.length > SCREEN_MOCKS_MAX) return { error: `A state takes at most ${SCREEN_MOCKS_MAX} mocks.` };
  const mocks: ScreenMock[] = [];
  for (const [index, raw] of value.entries()) {
    const mock = checkMock(raw);
    if (typeof mock === "string") return { error: `Mock ${index + 1}: ${mock}` };
    mocks.push(mock);
  }
  return { mocks };
};

const SEED_SHAPE = 'The seed is {"local"?: {"key": "value"}, "cookies"?: {"name": "value"}}.';

const seedList = (value: unknown, what: string, check: (key: string, value: unknown) => string | undefined): Checked<"list", Record<string, string>> => {
  if (value === undefined || value === null) return { list: {} };
  const raw = record(value);
  if (raw === undefined) return { error: SEED_SHAPE };
  const entries = Object.entries(raw);
  if (entries.length > SCREEN_SEED_MAX) return { error: `A seed takes at most ${SCREEN_SEED_MAX} ${what}.` };
  const list: Record<string, string> = {};
  for (const [key, item] of entries) {
    const refused = check(key, item);
    if (refused !== undefined) return { error: refused };
    list[key] = item as string;
  }
  return { list };
};

export const checkSeed = (value: unknown): Checked<"seed", ScreenSeed | undefined> => {
  if (value === undefined || value === null) return { seed: undefined };
  const raw = record(value);
  if (raw === undefined || Object.keys(raw).some((key) => key !== "local" && key !== "cookies")) return { error: SEED_SHAPE };
  const local = seedList(raw.local, "localStorage keys", (key, item) => (key === "" ? "A localStorage key is a name." : typeof item !== "string" ? `The localStorage key ${JSON.stringify(key)} takes text.` : undefined));
  if ("error" in local) return local;
  const cookies = seedList(raw.cookies, "cookies", (name, item) =>
    settableCookie(name, item) ? undefined : `The cookie ${JSON.stringify(name)} has a name of letters, digits and !#$%&'*+-.^_\`|~, and a value with no spaces, quotes, commas, semicolons or backslashes.`,
  );
  if ("error" in cookies) return cookies;
  const hasLocal = Object.keys(local.list).length > 0;
  const hasCookies = Object.keys(cookies.list).length > 0;
  if (!hasLocal && !hasCookies) return { seed: undefined };
  return { seed: { ...(hasLocal ? { local: local.list } : {}), ...(hasCookies ? { cookies: cookies.list } : {}) } };
};

export function matchMock<M extends { readonly method?: string; readonly url: string }>(mocks: ReadonlyArray<M>, request: { readonly method: string; readonly url: string }): M | undefined {
  let parsed: URL;
  try {
    parsed = new URL(request.url);
  } catch {
    return undefined;
  }
  const method = request.method.toUpperCase();
  for (const mock of mocks) {
    if (mock.method !== undefined && mock.method.toUpperCase() !== method) continue;
    const pattern = mock.url;
    const withQuery = pattern.indexOf("?") !== -1;
    const local = pattern.charAt(0) === "/";
    const subject = (local ? "" : parsed.origin) + parsed.pathname + (withQuery ? parsed.search : "");
    const source = pattern
      .split("*")
      .map((part) => part.replace(/[.+?^${}()|[\]\\]/g, "\\$&"))
      .join(".*");
    if (new RegExp(`^${source}$`).test(subject)) return mock;
  }
  return undefined;
}

export const describeTarget = (target: ScreenTarget): string => {
  if (target.role !== undefined) return target.name === undefined ? target.role : `${target.role} ${target.name}`;
  if (target.text !== undefined) return `"${target.text}"`;
  return target.selector ?? "";
};

export const STEP_REASON_MAX = 300;

export const stepReason = (reason: string): string => {
  const text = reason.replace(/\s+/g, " ").trim();
  return text.length <= STEP_REASON_MAX ? text : `${text.slice(0, STEP_REASON_MAX - 1).trimEnd()}…`;
};

export const stepFailure = (steps: ReadonlyArray<ScreenStep>, index: number, reason: string): string => {
  const step = steps[index];
  return `Step ${index + 1}${step === undefined ? "" : `, ${describeStep(step)}`}, failed: ${stepReason(reason)}`;
};

export const BROKEN_STATE = "This Screen's saved state does not hold up, so it is not shown:";

export const hasSavedState = (state: { readonly steps?: ReadonlyArray<unknown>; readonly mocks?: ReadonlyArray<unknown>; readonly seed?: unknown }): boolean =>
  (state.steps?.length ?? 0) > 0 || (state.mocks?.length ?? 0) > 0 || (state.seed !== undefined && state.seed !== null);

export const screenHoldsState = (props: { readonly route: string; readonly steps?: ReadonlyArray<unknown>; readonly mocks?: ReadonlyArray<unknown>; readonly seed?: unknown }): boolean =>
  hasSavedState(props) || takeUnframedParams(props.route).restore !== undefined;

export const checkSavedState = (props: {
  readonly steps?: unknown;
  readonly mocks?: unknown;
  readonly seed?: unknown;
}): { readonly state: { readonly steps: ReadonlyArray<ScreenStep>; readonly mocks: ReadonlyArray<ScreenMock>; readonly seed?: ScreenSeed } | undefined } | { readonly error: string } => {
  const steps = checkSteps(props.steps);
  if ("error" in steps) return { error: `${BROKEN_STATE} ${steps.error}` };
  const mocks = checkMocks(props.mocks);
  if ("error" in mocks) return { error: `${BROKEN_STATE} ${mocks.error}` };
  const seed = checkSeed(props.seed);
  if ("error" in seed) return { error: `${BROKEN_STATE} ${seed.error}` };
  if (!hasSavedState({ steps: steps.steps, mocks: mocks.mocks, seed: seed.seed })) return { state: undefined };
  return { state: { steps: steps.steps, mocks: mocks.mocks, ...(seed.seed === undefined ? {} : { seed: seed.seed }) } };
};

export interface Recording {
  readonly existing: number;
  readonly steps: ReadonlyArray<ScreenStep>;
  readonly dropped: boolean;
  readonly listening: boolean;
}

export const newRecording = (existing: number): Recording => ({ existing, steps: [], dropped: false, listening: false });

export const listening = (recording: Recording): Recording => (recording.listening ? recording : { ...recording, listening: true });

export const RECORDING_STARTING = "Starting…";

export const recordStep = (recording: Recording, step: ScreenStep): Recording =>
  recording.existing + recording.steps.length < SCREEN_STEPS_MAX ? { ...recording, steps: [...recording.steps, step] } : { ...recording, dropped: true };

export const recordingLabel = (recording: Recording): string => (recording.listening ? `${Math.min(recording.existing + recording.steps.length, SCREEN_STEPS_MAX)} of ${SCREEN_STEPS_MAX} steps` : RECORDING_STARTING);

export const RECORDING_FULL = `Recording stopped at ${SCREEN_STEPS_MAX} steps, the most a state takes, so what you did after that is not part of this state.`;

export const describeStep = (step: ScreenStep): string => {
  switch (step.action) {
    case "type":
      return `type "${step.text}" into ${describeTarget(step.target)}`;
    case "press":
      return step.target === undefined ? `press ${step.key}` : `press ${step.key} in ${describeTarget(step.target)}`;
    case "wait":
      return `wait for ${describeTarget(step.target)}`;
    case "scroll":
      return `scroll to ${describeTarget(step.target)}`;
    default:
      return `${step.action} ${describeTarget(step.target)}`;
  }
};

interface ScreenLabelInput {
  readonly branch: string;
  readonly route: string;
  readonly state?: string | undefined;
  readonly warnings?: number;
}

export const screenLabelParts = (input: ScreenLabelInput): { readonly text: string; readonly detail?: string | undefined } => {
  const where = input.state?.trim() || input.route;
  const warnings = input.warnings ?? 0;
  const tail = warnings === 0 ? where : `${where} · ⚠ ${warnings}`;
  return input.branch === "" ? { text: tail } : { text: input.branch, detail: `· ${tail}` };
};

export const screenLabel = (input: ScreenLabelInput): string => {
  const { text, detail } = screenLabelParts(input);
  return detail === undefined ? text : `${text} ${detail}`;
};

const changeCount = new Intl.NumberFormat("en-US");

export const branchChip = (input: { readonly branch: string; readonly changes: number }): { readonly name: string; readonly count: string | undefined; readonly label: string; readonly changes: string } => {
  if (input.changes <= 0) return { name: input.branch, count: undefined, label: `Branch ${input.branch}`, changes: "Changes" };
  const count = changeCount.format(input.changes);
  return { name: input.branch, count, label: `Branch ${input.branch}, ${count} changed ${input.changes === 1 ? "file" : "files"}`, changes: `Changes (${count})` };
};

export const followNavigation = <P extends { readonly route: string; readonly steps?: unknown; readonly mocks?: unknown; readonly seed?: unknown; readonly state?: unknown }>(props: P, reported: string): Omit<P, "steps" | "mocks" | "seed" | "state"> | undefined => {
  const route = normaliseRoute(reported);
  if (route === undefined || route === props.route) return undefined;
  const { steps: _steps, mocks: _mocks, seed: _seed, state: _state, ...rest } = props;
  return { ...rest, route };
};
