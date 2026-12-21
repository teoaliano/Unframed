
type DialMatch = string | number | boolean;

type DialCondition = { readonly [path: string]: ReadonlyArray<DialMatch> };

type DialEntry = (
  | { readonly kind: "number"; readonly value: number }
  | { readonly kind: "boolean"; readonly value: boolean }
  | { readonly kind: "color"; readonly value: string }
  | { readonly kind: "text"; readonly value: string }
  | { readonly kind: "range"; readonly value: number; readonly min: number; readonly max: number; readonly step?: number }
  | { readonly kind: "select"; readonly value: string; readonly options: ReadonlyArray<string> }
  | { readonly kind: "folder"; readonly of: DialSchema }
) & { readonly description?: string; readonly when?: DialCondition };

export type DialSchema = { readonly [key: string]: DialEntry };

type DialValues = { [key: string]: unknown };

export type Normalised =
  | { readonly ok: true; readonly schema: DialSchema; readonly dialkit: Record<string, unknown> }
  | { readonly ok: false; readonly error: string };

interface DialRules {
  readonly normalise: (config: unknown, descriptions?: unknown, conditions?: unknown) => Normalised;
  readonly defaults: (schema: DialSchema) => DialValues;
  readonly merge: (schema: DialSchema, saved: unknown) => DialValues;
  readonly assign: (current: DialValues, next: unknown) => DialValues;
  readonly hidden: (schema: DialSchema, values: unknown) => ReadonlyArray<string>;
}

export function dialRules(): DialRules {
  const isObject = (value: unknown): value is Record<string, unknown> =>
    typeof value === "object" && value !== null && !Array.isArray(value);
  const COLOUR = /^#([0-9A-Fa-f]{3}|[0-9A-Fa-f]{6}|[0-9A-Fa-f]{8})$/;
  const isNumber = (value: unknown): value is number => typeof value === "number" && Number.isFinite(value);

  type Built = { schema: Record<string, DialEntry>; dialkit: Record<string, unknown> } | { error: string };

  const build = (config: Record<string, unknown>, path: string): Built => {
    const schema: Record<string, DialEntry> = {};
    const dialkit: Record<string, unknown> = {};
    for (const key of Object.keys(config)) {
      const value = config[key];
      const at = `${path}.${key}`;
      if (isNumber(value)) {
        schema[key] = { kind: "number", value };
        dialkit[key] = value;
      } else if (typeof value === "boolean") {
        schema[key] = { kind: "boolean", value };
        dialkit[key] = value;
      } else if (typeof value === "string") {
        if (COLOUR.test(value)) {
          schema[key] = { kind: "color", value };
          dialkit[key] = { type: "color", default: value };
        } else {
          schema[key] = { kind: "text", value };
          dialkit[key] = { type: "text", default: value };
        }
      } else if (Array.isArray(value)) {
        if ((value.length === 3 || value.length === 4) && value.every(isNumber)) {
          const [current, min, max, step] = value as number[];
          schema[key] = { kind: "range", value: current!, min: min!, max: max!, ...(step === undefined ? {} : { step }) };
          dialkit[key] = value;
        } else if (value.length > 0 && value.every((item) => typeof item === "string")) {
          const options = value as string[];
          schema[key] = { kind: "select", value: options[0]!, options };
          dialkit[key] = { type: "select", options, default: options[0] };
        } else {
          return { error: `${at}: an array must be [value, min, max] numbers or a list of strings` };
        }
      } else if (isObject(value)) {
        const nested = build(value, at);
        if ("error" in nested) return nested;
        schema[key] = { kind: "folder", of: nested.schema };
        dialkit[key] = nested.dialkit;
      } else {
        return { error: `${at}: a parameter must be a number, a switch, text, a colour, a range or a list` };
      }
    }
    return { schema, dialkit };
  };

  const describe = (schema: DialSchema, descriptions: Record<string, unknown>, prefix: string): DialSchema => {
    const described: Record<string, DialEntry> = {};
    for (const key of Object.keys(schema)) {
      const path = prefix === "" ? key : prefix + "." + key;
      const entry = schema[key]!;
      const text = Object.prototype.hasOwnProperty.call(descriptions, path) && typeof descriptions[path] === "string" ? (descriptions[path] as string).trim() : "";
      const inner = entry.kind === "folder" ? { ...entry, of: describe(entry.of, descriptions, path) } : entry;
      described[key] = text === "" ? inner : { ...inner, description: text };
    }
    return described;
  };

  const entryAt = (schema: DialSchema, path: string): DialEntry | undefined => {
    let level: DialSchema | undefined = schema;
    let entry: DialEntry | undefined;
    for (const key of path.split(".")) {
      entry = level !== undefined && Object.prototype.hasOwnProperty.call(level, key) ? level[key] : undefined;
      level = entry?.kind === "folder" ? entry.of : undefined;
    }
    return entry;
  };

  const conditionFor = (schema: DialSchema, path: string, raw: unknown): DialCondition | undefined => {
    if (!isObject(raw)) return undefined;
    const condition: Record<string, ReadonlyArray<DialMatch>> = {};
    for (const on of Object.keys(raw)) {
      const target = entryAt(schema, on);
      if (on === path || on.startsWith(path + ".") || target === undefined || target.kind === "folder") continue;
      const wanted = raw[on];
      const matches = (Array.isArray(wanted) ? wanted : [wanted]).filter((value): value is DialMatch => typeof value === "string" || typeof value === "boolean" || isNumber(value));
      if (matches.length > 0) condition[on] = matches;
    }
    return Object.keys(condition).length > 0 ? condition : undefined;
  };

  const plain = (text: string): string => text.toLowerCase().replace(/[^a-z0-9]/g, "");

  const condition = (root: DialSchema, schema: DialSchema, conditions: Record<string, unknown>, prefix: string): DialSchema => {
    const at = (key: string) => (prefix === "" ? key : prefix + "." + key);
    const selects = Object.keys(schema).filter((key) => schema[key]!.kind === "select");
    const conditioned: Record<string, DialEntry> = {};
    for (const key of Object.keys(schema)) {
      const path = at(key);
      const entry = schema[key]!;
      const inner = entry.kind === "folder" ? { ...entry, of: condition(root, entry.of, conditions, path) } : entry;
      let when = Object.prototype.hasOwnProperty.call(conditions, path) ? conditionFor(root, path, conditions[path]) : undefined;
      if (when === undefined && entry.kind === "folder") {
        for (const select of selects) {
          const options = (schema[select] as { options: ReadonlyArray<string> }).options;
          const option = options.find((each) => plain(each) !== "" && plain(each) === plain(key));
          if (option !== undefined) {
            when = { [at(select)]: [option] };
            break;
          }
        }
      }
      conditioned[key] = when === undefined ? inner : { ...inner, when };
    }
    return conditioned;
  };

  const normalise = (config: unknown, descriptions?: unknown, conditions?: unknown): Normalised => {
    if (!isObject(config)) return { ok: false, error: "dials: the parameters must be an object" };
    const built = build(config, "dials");
    if ("error" in built) return { ok: false, error: built.error };
    const described = isObject(descriptions) ? describe(built.schema, descriptions, "") : built.schema;
    return { ok: true, schema: condition(described, described, isObject(conditions) ? conditions : {}, ""), dialkit: built.dialkit };
  };

  const defaults = (schema: DialSchema): DialValues => {
    const values: DialValues = {};
    for (const key of Object.keys(schema)) {
      const entry = schema[key]!;
      values[key] = entry.kind === "folder" ? defaults(entry.of) : entry.value;
    }
    return values;
  };

  const merge = (schema: DialSchema, saved: unknown): DialValues => {
    const from = isObject(saved) ? saved : {};
    const values: DialValues = {};
    for (const key of Object.keys(schema)) {
      const entry = schema[key]!;
      if (entry.kind === "folder") {
        values[key] = merge(entry.of, from[key]);
        continue;
      }
      const value = from[key];
      values[key] = value !== undefined && typeof value === typeof entry.value ? value : entry.value;
    }
    return values;
  };

  const assign = (current: DialValues, next: unknown): DialValues => {
    const values: DialValues = { ...current };
    if (!isObject(next)) return values;
    for (const key of Object.keys(next)) {
      const before = values[key];
      const after = next[key];
      values[key] = isObject(before) && isObject(after) ? assign(before, after) : after;
    }
    return values;
  };

  const hidden = (schema: DialSchema, values: unknown): ReadonlyArray<string> => {
    const merged = merge(schema, values);
    const valueAt = (path: string): unknown => {
      let level: unknown = merged;
      for (const key of path.split(".")) level = isObject(level) ? level[key] : undefined;
      return level;
    };
    const parentOf = (path: string): string => (path.includes(".") ? path.slice(0, path.lastIndexOf(".")) : "");
    const leadsTo = (from: string, to: string, visited: Set<string>): boolean => {
      if (from === to) return true;
      if (from === "" || visited.has(from)) return false;
      visited.add(from);
      return [parentOf(from), ...Object.keys(entryAt(schema, from)?.when ?? {})].some((next) => leadsTo(next, to, visited));
    };
    const seen = new Map<string, boolean>();
    const shows = (path: string): boolean => {
      const known = seen.get(path);
      if (known !== undefined) return known;
      seen.set(path, true);
      const parent = parentOf(path);
      const when = entryAt(schema, path)?.when ?? {};
      const visible =
        (parent === "" || shows(parent)) &&
        Object.keys(when).every((on) => (leadsTo(on, path, new Set()) || shows(on)) && when[on]!.includes(valueAt(on) as DialMatch));
      seen.set(path, visible);
      return visible;
    };
    const paths: string[] = [];
    const walk = (level: DialSchema, prefix: string) => {
      for (const key of Object.keys(level)) {
        const path = prefix === "" ? key : prefix + "." + key;
        const entry = level[key]!;
        if (!shows(path)) paths.push(path);
        if (entry.kind === "folder") walk(entry.of, path);
      }
    };
    walk(schema, "");
    return paths;
  };

  return { normalise, defaults, merge, assign, hidden };
}

const rules = dialRules();
export const normaliseDials = rules.normalise;
export const defaultDialValues = rules.defaults;
export const mergeDialValues = rules.merge;
export const assignDialValues = rules.assign;
export const hiddenDials = rules.hidden;

export const changedDialValues = (schema: DialSchema, values: unknown): Record<string, string | number | boolean> => {
  const changed: Record<string, string | number | boolean> = {};
  const walk = (level: DialSchema, current: DialValues, prefix: string) => {
    for (const key of Object.keys(level)) {
      const entry = level[key]!;
      const path = prefix === "" ? key : prefix + "." + key;
      if (entry.kind === "folder") {
        walk(entry.of, current[key] as DialValues, path);
        continue;
      }
      const value = current[key];
      if (value !== entry.value && (typeof value === "string" || typeof value === "number" || typeof value === "boolean")) changed[path] = value;
    }
  };
  walk(schema, rules.merge(schema, values), "");
  return changed;
};

export const withoutDialPaths = (values: unknown, applied: Readonly<Record<string, unknown>>): DialValues => {
  const isObject = (value: unknown): value is DialValues => typeof value === "object" && value !== null && !Array.isArray(value);
  const prune = (level: DialValues, prefix: string): DialValues => {
    const kept: DialValues = {};
    for (const key of Object.keys(level)) {
      const path = prefix === "" ? key : prefix + "." + key;
      const value = level[key];
      if (Object.prototype.hasOwnProperty.call(applied, path) && applied[path] === value) continue;
      if (isObject(value)) {
        const inner = prune(value, path);
        if (Object.keys(inner).length > 0) kept[key] = inner;
      } else {
        kept[key] = value;
      }
    }
    return kept;
  };
  return isObject(values) ? prune(values, "") : {};
};

export interface DialsAnnouncement {
  readonly type: "unframed:dials";
  readonly name: string;
  readonly config: unknown;
  readonly schema: DialSchema;
  readonly values: DialValues;
  readonly descriptions?: unknown;
  readonly conditions?: unknown;
}

interface BridgeWheel {
  readonly ctrlKey: boolean;
  readonly metaKey: boolean;
  readonly shiftKey: boolean;
  readonly altKey: boolean;
  readonly deltaX: number;
  readonly deltaY: number;
  readonly deltaZ: number;
  readonly deltaMode: number;
  readonly clientX: number;
  readonly clientY: number;
  preventDefault(): void;
}

interface BridgeMenuEvent {
  readonly clientX: number;
  readonly clientY: number;
  preventDefault(): void;
}

interface BridgeWindow {
  parent: { postMessage(message: unknown, targetOrigin: string): void };
  location: { readonly origin: string };
  addEventListener(type: "message", listener: (event: { source: unknown; origin: string; data: unknown }) => void): void;
  addEventListener(type: "wheel", listener: (event: BridgeWheel) => void, options: { passive: boolean }): void;
  addEventListener(type: "contextmenu", listener: (event: BridgeMenuEvent) => void): void;
  addEventListener(type: "unframed:tokens", listener: () => void): void;
  __hfVariables?: { unframedDials?: unknown };
  unframed?: unknown;
  console: { error(...args: unknown[]): void };
  document?: { head: { appendChild(node: unknown): unknown }; createElement(tag: "script"): { src: string } };
  unframedEditPeer?: unknown;
  unframedEditBridge?: boolean;
  unframedDialsApplied?: () => void;
}

function installDialsBridge(win: BridgeWindow, dials: DialRules, parents: ReadonlyArray<string>): void {
  const LOOPBACK = /^http:\/\/(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/i;
  const framed = (win.parent as unknown) !== win;
  type State = { name: string; config: unknown; descriptions: unknown; conditions: unknown; schema: DialSchema; values: DialValues; apply: (values: DialValues) => void };
  let state: State | undefined;
  let asker: string | undefined;
  let menuAsker: string | undefined;
  let editLoaded = false;

  const run = (current: State) => {
    try {
      current.apply(current.values);
    } catch (error) {
      win.console.error("[unframed] applying parameters failed", error);
    }
    win.unframedDialsApplied?.();
  };

  const announce = (to?: string) => {
    if (!framed || state === undefined) return;
    const message = { type: "unframed:dials", name: state.name, config: state.config, descriptions: state.descriptions, conditions: state.conditions, schema: state.schema, values: state.values };
    try {
      win.parent.postMessage(message, to ?? asker ?? win.location.origin);
    } catch (error) {
      win.console.error("[unframed] could not announce the parameters", error);
    }
  };

  const withdraw = (current: State) => {
    if (state !== current) return;
    state = undefined;
    if (!framed) return;
    try {
      win.parent.postMessage({ type: "unframed:dials:gone", name: current.name }, asker ?? win.location.origin);
    } catch (error) {
      win.console.error("[unframed] could not withdraw the parameters", error);
    }
  };

  const set = (next: unknown) => {
    if (state === undefined) return;
    state.values = dials.merge(state.schema, dials.assign(state.values, next));
    run(state);
  };

  const declare = (name: unknown, config: unknown, apply: unknown, descriptions?: unknown, conditions?: unknown) => {
    const normalised = dials.normalise(config, descriptions, conditions);
    if (!normalised.ok) {
      win.console.error("[unframed] " + normalised.error);
      return null;
    }
    const current: State = {
      name: name === null || name === undefined ? "Parameters" : String(name),
      config,
      descriptions: typeof descriptions === "object" && descriptions !== null && !Array.isArray(descriptions) ? descriptions : null,
      conditions: typeof conditions === "object" && conditions !== null && !Array.isArray(conditions) ? conditions : null,
      schema: normalised.schema,
      values: dials.merge(normalised.schema, win.__hfVariables?.unframedDials ?? null),
      apply: typeof apply === "function" ? (apply as (values: DialValues) => void) : () => {},
    };
    state = current;
    run(current);
    announce();
    return {
      get values() {
        return current.values;
      },
      set,
      dispose: () => withdraw(current),
    };
  };

  const defaultDials = (config: unknown) => {
    const normalised = dials.normalise(config);
    return normalised.ok ? dials.defaults(normalised.schema) : null;
  };

  win.addEventListener("message", (event) => {
    if (event.source !== win.parent) return;
    if (event.origin !== win.location.origin && !LOOPBACK.test(event.origin) && !parents.includes(event.origin)) return;
    const data = event.data as { type?: unknown; values?: unknown } | null;
    if (typeof data !== "object" || data === null) return;
    if (data.type === "unframed:dials:hello") {
      if (event.origin !== win.location.origin) asker = event.origin;
      menuAsker = (data as { menus?: unknown }).menus === true ? event.origin : undefined;
      announce(event.origin);
    } else if (data.type === "unframed:dials:set") {
      set(data.values);
    } else if (data.type === "unframed:edit:hello") {
      win.unframedEditPeer = event.origin;
      if (!editLoaded && win.unframedEditBridge !== true && win.document !== undefined) {
        editLoaded = true;
        const script = win.document.createElement("script");
        script.src = "unframed-edit.js";
        win.document.head.appendChild(script);
      }
    }
  });

  win.addEventListener("unframed:tokens", () => {
    if (state !== undefined) run(state);
  });

  if (framed) {
    win.addEventListener(
      "wheel",
      (event) => {
        if (!event.ctrlKey && !event.metaKey) return;
        event.preventDefault();
        if (asker === undefined) return;
        const { ctrlKey, metaKey, shiftKey, altKey, deltaX, deltaY, deltaZ, deltaMode, clientX, clientY } = event;
        try {
          win.parent.postMessage({ type: "unframed:wheel", ctrlKey, metaKey, shiftKey, altKey, deltaX, deltaY, deltaZ, deltaMode, clientX, clientY }, asker);
        } catch (error) {
          win.console.error("[unframed] could not hand the zoom to the canvas", error);
        }
      },
      { passive: false },
    );
  }

  if (framed) {
    win.addEventListener("contextmenu", (event) => {
      if (menuAsker === undefined) return;
      event.preventDefault();
      try {
        win.parent.postMessage({ type: "unframed:contextmenu", clientX: event.clientX, clientY: event.clientY }, menuAsker);
      } catch (error) {
        win.console.error("[unframed] could not hand the right-click to the canvas", error);
      }
    });
  }

  const existing = typeof win.unframed === "object" && win.unframed !== null ? (win.unframed as Record<string, unknown>) : {};
  win.unframed = { ...existing, dials: declare, defaultDials };
}

export const dialsBridgeSource = (parents: ReadonlyArray<string> = []): string =>
  [
    "/* unframed-dials.js: generated by Unframed and rewritten on every write. Do not edit it here: changes are lost. */",
    `(${installDialsBridge.toString()})(window, (${dialRules.toString()})(), ${JSON.stringify(parents)});`,
    "",
  ].join("\n");
