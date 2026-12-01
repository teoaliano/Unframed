import { DESIGN_FIELDS } from "../designFields.ts";
import { NON_ELEMENT_TAGS } from "../nonElementTags.ts";

const BRIDGE_PROPERTIES = [...new Set([...DESIGN_FIELDS.map((field) => field.property), "background-image", "display", "width", "height", "font-style", "text-decoration-line", "text-align", "flex-direction"])];

export type EditBox = { readonly x: number; readonly y: number; readonly w: number; readonly h: number };

interface EditStyle {
  getPropertyValue(name: string): string;
  getPropertyPriority(name: string): string;
  setProperty(name: string, value: string, priority?: string): void;
  removeProperty(name: string): string;
}

interface EditElement {
  readonly tagName: string;
  readonly nodeType: number;
  readonly parentElement: EditElement | null;
  readonly children: ArrayLike<EditElement>;
  readonly childNodes: ArrayLike<{ readonly nodeType: number }>;
  textContent: string | null;
  readonly style: EditStyle;
  getAttribute(name: string): string | null;
  setAttribute(name: string, value: string): void;
  removeAttribute(name: string): void;
  getBoundingClientRect(): { readonly left: number; readonly top: number; readonly width: number; readonly height: number };
  addEventListener?(type: string, listener: () => void): void;
  removeEventListener?(type: string, listener: () => void): void;
  focus?(): void;
  blur?(): void;
  readonly shadowRoot?: { querySelector(selector: string): EditElement | null; elementFromPoint?(x: number, y: number): EditElement | null } | null;
  getRootNode?(): unknown;
  matches?(selector: string): boolean;
  readonly id?: string;
  readonly nextSibling?: unknown;
  insertBefore?(node: unknown, reference: unknown): unknown;
  remove?(): void;
  cloneNode?(deep: boolean): EditElement;
  querySelectorAll?(selector: string): ArrayLike<EditElement>;
}

interface EditEvent {
  readonly type: string;
  readonly target: EditElement | null;
  composedPath?(): ReadonlyArray<unknown>;
  readonly key: string;
  readonly code?: string;
  readonly repeat?: boolean;
  readonly shiftKey: boolean;
  readonly metaKey: boolean;
  readonly ctrlKey: boolean;
  readonly detail?: number;
  readonly altKey?: boolean;
  readonly button?: number;
  readonly clientX?: number;
  readonly clientY?: number;
  readonly isTrusted?: boolean;
  readonly deltaX?: number;
  readonly deltaY?: number;
  readonly deltaMode?: number;
  preventDefault(): void;
  stopImmediatePropagation?(): void;
}

interface EditDocument {
  readonly body: EditElement;
  readonly documentElement?: EditElement;
  readonly visibilityState: string;
  readonly readyState: string;
  addEventListener(type: string, listener: (event: EditEvent) => void, capture: boolean): void;
  removeEventListener(type: string, listener: (event: EditEvent) => void, capture: boolean): void;
  querySelector(selector: string): EditElement | null;
  querySelectorAll?(selector: string): ArrayLike<EditElement>;
  elementFromPoint(x: number, y: number): EditElement | null;
  createElement(tag: string): EditElement;
  createRange?(): { selectNodeContents(node: EditElement): void; collapse?(toEnd: boolean): void };
}

interface SourceApi {
  describe(el: EditElement): unknown;
  levels(el: EditElement): Array<{ el: EditElement; component: string | null }>;
  owner(el: EditElement): string | null;
  instance?(el: EditElement): string | null;
}

interface EditWindow {
  readonly __unframedReplaying?: boolean;
  readonly parent: { postMessage(message: unknown, targetOrigin: string): void };
  readonly location: { readonly origin: string };
  readonly document: EditDocument;
  readonly console: { error(...args: unknown[]): void };
  addEventListener(type: "message", listener: (event: { source: unknown; origin: string; data: unknown }) => void): void;
  addEventListener(type: "load" | "scroll", listener: () => void): void;
  addEventListener(type: string, listener: (event: EditEvent) => void, capture: boolean | { readonly capture: boolean; readonly passive: boolean }): void;
  readonly scrollX: number;
  readonly scrollY: number;
  scrollTo(x: number, y: number): void;
  getComputedStyle(element: EditElement): { getPropertyValue(name: string): string };
  requestAnimationFrame(callback: () => void): unknown;
  focus?(): void;
  setTimeout(callback: () => void, ms: number): unknown;
  clearTimeout(timer: unknown): void;
  getSelection?(): { removeAllRanges(): void; addRange(range: unknown): void } | null;
  unframedEditPeer?: unknown;
  __timelines?: unknown;
  __player?: { getTime?: () => number; seek?: (time: number) => void };
  unframedDialsApplied?: () => void;
  __unframedSource?: SourceApi;
}

export function installEditBridge(win: EditWindow, properties: readonly string[], nonElements: readonly string[], stamp: boolean): void {
  const LOOPBACK = /^http:\/\/(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/i;
  const ID = /^[A-Za-z0-9_-]+$/;
  const EXCLUDED = [...nonElements, "head", "html", "body"];
  const GSAP_KEYS = [
    "duration", "ease", "delay", "repeat", "repeatDelay", "yoyo", "yoyoEase", "stagger", "paused", "parent", "lazy",
    "immediateRender", "overwrite", "callbackScope", "keyframes",
  ];
  const TRANSFORM = ["x", "y", "z", "scale", "scaleX", "scaleY", "scaleZ", "rotation", "rotationX", "rotationY", "rotationZ", "skewX", "skewY", "xPercent", "yPercent"];
  const KEYS_FORWARDED = ["v", "V", "i", "I", "Escape"];
  const TRANSPORT_KEYS = [" ", "ArrowLeft", "ArrowRight", "j", "J", "k", "K", "l", "L", "m", "M", "o", "O"];

  const doc = win.document;
  const CELL = "data-uf-cell";
  const cellOf = (el: EditElement): EditElement | null => {
    const root = el.getRootNode?.() as { host?: EditElement } | undefined;
    const host = root?.host;
    return host !== undefined && host.getAttribute(CELL) !== null ? host : null;
  };
  const isCopy = (el: EditElement): boolean => el.getAttribute("data-hf-id") !== null && cellOf(el) !== null;
  const picked = new Map<string, EditElement>();
  const copiesOf = (id: string): EditElement[] => {
    if (typeof doc.querySelectorAll !== "function") return [];
    const found: EditElement[] = [];
    for (const host of Array.from(doc.querySelectorAll("[" + CELL + "]"))) {
      const copy = host.shadowRoot?.querySelector('[data-hf-id="' + id + '"]');
      if (copy) found.push(copy);
    }
    return found;
  };
  const primaryOf = (id: string): EditElement | null => {
    const all = copiesOf(id);
    const kept = picked.get(id);
    if (kept !== undefined && all.includes(kept)) return kept;
    return all[0] ?? null;
  };
  const copyAt = (event: EditEvent): EditElement | null => {
    for (const node of event.composedPath?.() ?? []) {
      const el = node as EditElement;
      if (el.nodeType === 1 && isCopy(el)) return el;
    }
    return null;
  };
  const sheet = stamp && doc.documentElement !== undefined ? doc.createElement("div") : null;
  if (sheet !== null) {
    sheet.setAttribute("data-uf-sheet", "");
    sheet.setAttribute("aria-hidden", "true");
    for (const [name, value] of [["position", "fixed"], ["inset", "0"], ["z-index", "2147483647"], ["background", "transparent"], ["cursor", "default"], ["pointer-events", "auto"]] as const) sheet.style.setProperty(name, value, "important");
  }
  let sheetShown = false;
  const showSheet = (on: boolean) => {
    if (sheet === null || on === sheetShown) return;
    sheetShown = on;
    if (on) doc.documentElement!.insertBefore?.(sheet, null);
    else sheet.remove?.();
  };
  const elementAt = (x: number, y: number): EditElement | null => {
    if (sheet === null) return doc.elementFromPoint(x, y);
    if (sheetShown) sheet.style.setProperty("pointer-events", "none", "important");
    let el = doc.elementFromPoint(x, y);
    for (let inner = el?.shadowRoot?.elementFromPoint?.(x, y) ?? null; inner !== null && inner !== el; inner = el?.shadowRoot?.elementFromPoint?.(x, y) ?? null) el = inner;
    if (sheetShown) sheet.style.setProperty("pointer-events", "auto", "important");
    return el;
  };
  const targetOf = (event: EditEvent): EditElement | null => (sheet !== null && event.target === sheet ? elementAt(event.clientX ?? 0, event.clientY ?? 0) : (copyAt(event) ?? event.target));
  let peer: string = typeof win.unframedEditPeer === "string" ? win.unframedEditPeer : win.location.origin;
  let listening = false;
  let locked: string[] = [];
  let hovered: EditElement | null = null;
  let external: EditElement | null = null;
  let selection: string[] = [];
  let watched: string[] = [];
  let frame: unknown = null;
  let last: Record<string, EditBox> = {};
  let lastCopies = "";
  let lastLayouts = "";
  let editing: { el: EditElement; id: string; original: string | null } | null = null;
  type HeldKey = { key: string; shiftKey: boolean; metaKey: boolean; ctrlKey: boolean };
  let pendingText: { id: string; keys: HeldKey[]; timer: unknown } | null = null;
  const TEXT_ANSWER_MS = 1000;
  const originals = new Map<EditElement, Map<string, () => void>>();

  const post = (message: Record<string, unknown>) => {
    try {
      win.parent.postMessage(message, peer);
    } catch (error) {
      win.console.error("[unframed] could not reach the editor", error);
    }
  };

  let scrolling: unknown = null;
  win.addEventListener("scroll", () => {
    if (scrolling !== null) return;
    scrolling = win.requestAnimationFrame(() => {
      scrolling = null;
      post({ type: "unframed:edit:scroll", x: win.scrollX, y: win.scrollY });
    });
  });

  const restoreScroll = (x: unknown, y: unknown) => {
    if (typeof x !== "number" || typeof y !== "number") return;
    const restore = () => win.scrollTo(x, y);
    if (doc.readyState === "complete") restore();
    else win.addEventListener("load", restore);
  };

  let stamped = 0;
  const stampable = (el: EditElement): boolean => stamp && el.nodeType === 1 && el !== doc.body && !EXCLUDED.includes(el.tagName.toLowerCase());
  const validId = (el: EditElement): string | null => {
    let id = el.getAttribute("data-hf-id");
    if (id === null && stampable(el)) {
      stamped += 1;
      id = "uf" + stamped;
      el.setAttribute("data-hf-id", id);
    }
    if (id === null || !ID.test(id)) return null;
    if (cellOf(el) !== null) return id;
    return doc.querySelector('[data-hf-id="' + id + '"]') === el ? id : null;
  };

  const isInBody = (el: EditElement): boolean => {
    for (let e: EditElement | null = el; e; e = e.parentElement) if (e === doc.body) return true;
    return false;
  };

  const inClone = (el: EditElement): boolean => {
    for (let e: EditElement | null = el; e; e = e.parentElement) if (e.getAttribute("data-uf-clone") !== null) return true;
    return false;
  };
  const pickable = (el: EditElement | null): boolean =>
    el !== null && el.nodeType === 1 && (isCopy(el) || (el !== doc.body && isInBody(el) && !EXCLUDED.includes(el.tagName.toLowerCase()) && !(stamp && inClone(el))));

  const isLocked = (el: EditElement): boolean => {
    for (let e: EditElement | null = el; e; e = e.parentElement) {
      const id = validId(e);
      if (id !== null && locked.includes(id)) return true;
    }
    return false;
  };

  const selectorOf = (el: EditElement): string => {
    const own = validId(el);
    if (own !== null) return '[data-hf-id="' + own + '"]';
    const steps: string[] = [];
    let e: EditElement | null = el;
    while (e && e !== doc.body && validId(e) === null) {
      const parent: EditElement | null = e.parentElement;
      let index = 1;
      if (parent) for (const sibling of Array.from(parent.children)) {
        if (sibling === e) break;
        if (sibling.tagName === e.tagName) index++;
      }
      steps.unshift(e.tagName.toLowerCase() + ":nth-of-type(" + index + ")");
      e = parent;
    }
    const base = e && e !== doc.body ? '[data-hf-id="' + validId(e) + '"]' : "body";
    return [base].concat(steps).join(" > ");
  };

  const NAME = /^[A-Za-z][\w-]*$/;
  const classesOf = (el: EditElement): string[] => (el.getAttribute("class") ?? "").split(/\s+/).filter((name) => NAME.test(name));
  const ownId = (el: EditElement): string | null => {
    const id = el.getAttribute("id");
    return id !== null && NAME.test(id) && doc.querySelector("#" + id) === el ? id : null;
  };
  const pathOf = (el: EditElement): string => {
    const steps: string[] = [];
    let e: EditElement | null = el;
    while (e && e !== doc.body) {
      const id = ownId(e);
      if (id !== null) {
        steps.unshift("#" + id);
        return steps.join(" > ");
      }
      const parent: EditElement | null = e.parentElement;
      const tag = e.tagName.toLowerCase();
      let index = 1;
      let same = 0;
      if (parent) for (const sibling of Array.from(parent.children)) {
        if (sibling.tagName !== e.tagName) continue;
        same++;
        if (sibling === e) index = same;
      }
      steps.unshift(tag + classesOf(e).map((name) => "." + name).join("") + (same > 1 ? ":nth-of-type(" + index + ")" : ""));
      e = parent;
    }
    return ["body"].concat(steps).join(" > ");
  };
  const nameOf = (el: EditElement): string => {
    const label = (el.getAttribute("aria-label") ?? "").trim();
    if (label !== "") return label.slice(0, 60);
    const text = textOnly(el) ? (el.textContent ?? "").replace(/\s+/g, " ").trim() : "";
    if (text !== "") return text.length > 40 ? text.slice(0, 39) + "…" : text;
    for (const attribute of ["data-slot", "data-testid", "id"]) {
      const value = (el.getAttribute(attribute) ?? "").trim();
      if (value !== "") return value.slice(0, 60);
    }
    return el.tagName.toLowerCase();
  };
  const sourceOf = (): SourceApi | undefined => (stamp ? win.__unframedSource : undefined);
  const inheritedClasses = (el: EditElement): string[] => {
    const found: string[] = [];
    for (let up = el.parentElement; up && up !== doc.body && found.length < 24; up = up.parentElement) {
      const value = up.getAttribute("class");
      if (value !== null && value.trim() !== "") found.push(value);
    }
    return found;
  };
  const screenFields = (el: EditElement, deep = false): { path?: string; name?: string; className?: string | null; inheritedClasses?: string[]; owner?: string | null; instance?: string | null; slot?: string | null; source?: unknown } => {
    if (!stamp) return {};
    const source = sourceOf();
    return {
      path: pathOf(el),
      name: nameOf(el),
      className: el.getAttribute("class"),
      owner: source?.owner(el) ?? null,
      instance: source?.instance?.(el) ?? null,
      slot: el.getAttribute("data-slot"),
      ...(deep ? { inheritedClasses: inheritedClasses(el) } : {}),
      ...(deep && source !== undefined ? { source: source.describe(el) } : {}),
    };
  };
  const levelsOf = (el: EditElement): Array<{ id: string | null; component: string | null }> | undefined => {
    const source = sourceOf();
    if (source === undefined) return undefined;
    return source.levels(el).map((level) => ({ id: validId(level.el), component: level.component }));
  };

  const keyOf = (el: EditElement): string => validId(el) ?? selectorOf(el);
  const resolveKey = (key: string): EditElement | null => {
    try {
      const el = doc.querySelector(ID.test(key) ? '[data-hf-id="' + key + '"]' : key);
      if (el !== null && ID.test(key)) return primaryOf(key) ?? el;
      return el;
    } catch {
      return null;
    }
  };

  const boxOf = (el: EditElement): EditBox => {
    const r = el.getBoundingClientRect();
    return { x: r.left, y: r.top, w: r.width, h: r.height };
  };

  const textOnly = (el: EditElement): boolean => el.childNodes.length > 0 && Array.from(el.childNodes).every((node) => node.nodeType === 3 || node.nodeType === 8);

  const kebab = (name: string): string => name.replace(/[A-Z]/g, (c) => "-" + c.toLowerCase());

  const animatedOf = (el: EditElement): string[] => {
    const found: string[] = [];
    const timelines = win.__timelines;
    if (typeof timelines !== "object" || timelines === null) return found;
    for (const timeline of Object.values(timelines)) {
      const tl = timeline as { getChildren?: (nested: boolean, tweens: boolean, timelines: boolean) => unknown[] };
      if (typeof tl?.getChildren !== "function") continue;
      for (const tween of tl.getChildren(true, true, false) as Array<{ targets?: () => unknown[]; vars?: Record<string, unknown> }>) {
        if (typeof tween.targets !== "function" || !tween.targets().includes(el)) continue;
        for (const key of Object.keys(tween.vars ?? {})) {
          if (GSAP_KEYS.includes(key) || /^on[A-Z]/.test(key)) continue;
          const name = TRANSFORM.includes(key) ? "transform" : key === "autoAlpha" ? "opacity" : kebab(key);
          if (!found.includes(name)) found.push(name);
        }
      }
    }
    return found;
  };

  const variantOf = (el: EditElement): Record<string, string> | null => {
    const host = cellOf(el);
    if (host === null) return null;
    const declaration = (host as unknown as { constructor: { declaration?: { variants?: Record<string, string[]> } } }).constructor.declaration;
    if (declaration?.variants === undefined) return null;
    const values: Record<string, string> = {};
    for (const name of Object.keys(declaration.variants)) values[name] = host.getAttribute(name) ?? "";
    return values;
  };

  const componentOf = (el: EditElement) => {
    const ctor = (el as unknown as { constructor: { declaration?: { tag: string; variants?: Record<string, string[]>; props?: Record<string, string> }; sheet?: unknown } }).constructor;
    const declaration = ctor?.declaration;
    if (declaration === undefined || typeof ctor.sheet !== "string") return undefined;
    const names = [...Object.keys(declaration.variants ?? {}), ...Object.keys(declaration.props ?? {})];
    return {
      tag: declaration.tag,
      sheet: ctor.sheet,
      declaration,
      attributes: Object.fromEntries(names.map((name) => [name, el.getAttribute(name)])),
    };
  };

  const RULE_HOST = /:host(?:\(((?:[^()]|\([^()]*\))*)\))?/g;
  const RULE_ATTRIBUTE = /\[\s*([A-Za-z][\w-]*)\s*(?:=\s*(?:"([^"]*)"|'([^']*)'|([^\]\s]+)))?\s*\]/g;
  const reachesCopy = (host: EditElement, el: EditElement, selector: string): boolean | "unknown" => {
    if (/:has\(/.test(selector)) return "unknown";
    for (const part of selector.matchAll(RULE_HOST)) {
      for (const attribute of (part[1] ?? "").matchAll(RULE_ATTRIBUTE)) {
        const value = attribute[2] ?? attribute[3] ?? attribute[4] ?? null;
        const actual = host.getAttribute(attribute[1]!);
        if (value === null ? actual === null : actual !== value) return false;
      }
    }
    const rest = selector.replace(RULE_HOST, " ").trim();
    if (rest === "" || el.matches === undefined) return false;
    try {
      return el.matches(rest);
    } catch {
      return false;
    }
  };
  const declarationsOf = (body: string) => {
    const found: Array<{ property: string; value: string; important: boolean }> = [];
    for (const part of body.split(";")) {
      const colon = part.indexOf(":");
      if (colon < 0) continue;
      const property = part.slice(0, colon).trim().toLowerCase();
      const raw = part.slice(colon + 1).trim();
      const important = /!\s*important$/i.test(raw);
      const value = raw.replace(/!\s*important$/i, "").trim();
      if (property !== "" && value !== "") found.push({ property, value, important });
    }
    return found;
  };
  const sheetRulesOf = (el: EditElement) => {
    const host = cellOf(el);
    if (host === null || typeof doc.querySelectorAll !== "function") return undefined;
    const styles = Array.from(doc.querySelectorAll("style")).filter((style) => style.id !== "unframed-tokens");
    const block = styles.findIndex((style) => style.getAttribute("data-uf-component-style") !== null);
    if (block < 0) return { rules: [], overrides: [] };
    const css = (styles[block]!.textContent ?? "").replace(/\/\*[\s\S]*?\*\//g, "");
    const seen = new Map<string, number>();
    type Found = { ref: { block: number; selector: string; occurrence: number }; declarations: Array<{ property: string; value: string; important: boolean }>; unknown: boolean };
    const found: Found[] = [];
    const overrides: Found[] = [];
    for (const match of css.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
      const selector = match[1]!.trim();
      if (selector === "" || selector.startsWith("@")) continue;
      const occurrence = seen.get(selector) ?? 0;
      seen.set(selector, occurrence + 1);
      const reaches = reachesCopy(host, el, selector);
      if (reaches === false) {
        if (/:host\(/.test(selector)) overrides.push({ ref: { block, selector, occurrence }, declarations: declarationsOf(match[2]!), unknown: false });
        continue;
      }
      found.push({ ref: { block, selector, occurrence }, declarations: declarationsOf(match[2]!), unknown: reaches === "unknown" });
    }
    return { rules: found, overrides };
  };

  const reportOf = (el: EditElement, deep = false) => {
    const sheet = sheetRulesOf(el);
    const style = win.getComputedStyle(el);
    const inline: Record<string, string | null> = {};
    const computed: Record<string, string> = {};
    for (const property of properties) {
      const value = el.style.getPropertyValue(property);
      inline[property] = value === "" ? null : value;
      computed[property] = style.getPropertyValue(property);
    }
    const tag = el.tagName.toLowerCase();
    return {
      id: validId(el),
      selector: selectorOf(el),
      tag,
      box: boxOf(el),
      text: textOnly(el) ? el.textContent : null,
      inline,
      computed,
      src: tag === "img" ? el.getAttribute("src") : null,
      animated: animatedOf(el),
      variant: variantOf(el),
      component: componentOf(el),
      sheetRules: sheet?.rules,
      sheetOverrides: sheet?.overrides,
      ...screenFields(el, deep),
    };
  };

  const hoverTarget = (target: EditElement | null): EditElement | null => {
    let el: EditElement | null = target;
    while (el && !pickable(el)) el = el.parentElement;
    if (el === null || isLocked(el)) return null;
    return el;
  };

  const shownBox = (el: EditElement): boolean => {
    const box = boxOf(el);
    return box.w > 0 || box.h > 0;
  };
  const px = (value: string): number => {
    const parsed = parseFloat(value);
    return Number.isFinite(parsed) ? parsed : 0;
  };
  const linesOf = (el: EditElement): EditBox[] => {
    if (!textOnly(el) || !doc.createRange) return [];
    const range = doc.createRange() as unknown as { selectNodeContents(node: EditElement): void; getClientRects?(): ArrayLike<{ left: number; top: number; width: number; height: number }> };
    range.selectNodeContents(el);
    if (typeof range.getClientRects !== "function") return [];
    return Array.from(range.getClientRects())
      .filter((rect) => rect.width > 0 && rect.height > 0)
      .map((rect) => ({ x: rect.left, y: rect.top, w: rect.width, h: rect.height }));
  };
  const layoutOf = (el: EditElement) => {
    const style = win.getComputedStyle(el);
    const read = (name: string) => style.getPropertyValue(name);
    const parent = el.parentElement;
    const parentStyle = parent === null || parent === doc.body ? null : win.getComputedStyle(parent);
    return {
      display: read("display"),
      direction: read("flex-direction"),
      wrap: read("flex-wrap"),
      position: read("position"),
      gap: { row: px(read("row-gap")), column: px(read("column-gap")) },
      padding: [px(read("padding-top")), px(read("padding-right")), px(read("padding-bottom")), px(read("padding-left"))],
      radius: [px(read("border-top-left-radius")), px(read("border-top-right-radius")), px(read("border-bottom-right-radius")), px(read("border-bottom-left-radius"))],
      children: Array.from(el.children)
        .filter((child) => pickable(child) && shownBox(child))
        .map((child) => ({ id: validId(child), box: boxOf(child) })),
      parent:
        parent === null || parent === doc.body || !pickable(parent)
          ? null
          : {
              id: validId(parent),
              box: boxOf(parent),
              display: parentStyle?.getPropertyValue("display") ?? "",
              direction: parentStyle?.getPropertyValue("flex-direction") ?? "",
              siblings: Array.from(parent.children)
                .filter((child) => pickable(child) && shownBox(child))
                .map((child) => ({ id: validId(child), box: boxOf(child) })),
            },
      lines: linesOf(el),
    };
  };

  const schedule = () => {
    if (frame !== null || current().length === 0) return;
    frame = win.requestAnimationFrame(tick);
  };

  const current = (): Array<[string, EditElement]> => {
    const found: Array<[string, EditElement]> = [];
    const add = (el: EditElement | null) => {
      if (el !== null && !found.some((entry) => entry[1] === el)) found.push([keyOf(el), el]);
    };
    add(hovered);
    add(external);
    for (const key of selection) add(resolveKey(key));
    for (const key of watched) add(resolveKey(key));
    return found;
  };

  const tick = () => {
    frame = null;
    const targets = current();
    if (targets.length === 0) return;
    if (doc.visibilityState !== "hidden") {
      const boxes: Record<string, EditBox> = {};
      let moved = false;
      const copies: Record<string, EditBox[]> = {};
      for (const [key, el] of targets) {
        const box = boxOf(el);
        boxes[key] = box;
        const before = last[key];
        if (before === undefined || before.x !== box.x || before.y !== box.y || before.w !== box.w || before.h !== box.h) moved = true;
        if (isCopy(el)) copies[key] = copiesOf(key).map(boxOf);
      }
      if (moved) post({ type: "unframed:edit:boxes", boxes });
      last = boxes;
      if (stamp) {
        const layouts: Record<string, unknown> = {};
        for (const [key, el] of targets) layouts[key] = layoutOf(el);
        const shown = JSON.stringify(layouts);
        if (shown !== lastLayouts) {
          lastLayouts = shown;
          post({ type: "unframed:edit:layouts", layouts });
        }
      }
      const serialised = JSON.stringify(copies);
      if (serialised !== lastCopies) {
        lastCopies = serialised;
        post({ type: "unframed:edit:copies", copies });
      }
    }
    schedule();
  };

  const familiesOf = (): string[] => {
    const found: string[] = [];
    const walk = (el: EditElement) => {
      const first = win.getComputedStyle(el).getPropertyValue("font-family").split(",")[0]!.trim().replace(/^["']|["']$/g, "");
      if (first !== "" && !found.includes(first)) found.push(first);
      for (const child of Array.from(el.children)) if (pickable(child)) walk(child);
    };
    walk(doc.body);
    return found;
  };

  const idsMatching = (selector: string): string[] => {
    if (typeof doc.querySelectorAll !== "function") return [];
    try {
      return Array.from(doc.querySelectorAll(selector)).flatMap((el) => {
        const id = validId(el);
        return id === null ? [] : [id];
      });
    } catch {
      return [];
    }
  };

  const reportSelection = () => {
    const elements: Array<ReturnType<typeof reportOf>> = [];
    for (const key of selection) {
      const el = resolveKey(key);
      if (el !== null) elements.push(reportOf(el, true));
    }
    post({ type: "unframed:edit:report", elements, families: familiesOf() });
    last = {};
    schedule();
  };

  const levelTarget = (el: EditElement, deepest: boolean): EditElement => {
    const source = sourceOf();
    if (source === undefined || isCopy(el)) return el;
    const levels = source.levels(el).map((level) => level.el);
    if (deepest) return levels[levels.length - 1] ?? el;
    let at = -1;
    levels.forEach((level, index) => {
      const id = level.getAttribute("data-hf-id");
      if (id !== null && selection.includes(id)) at = index;
    });
    return levels[at >= 0 ? at : 0] ?? el;
  };

  const onMove = (event: EditEvent) => {
    if (!listening || editing !== null) return;
    const found = hoverTarget(targetOf(event));
    const el = found === null ? null : levelTarget(found, event.metaKey === true || event.ctrlKey === true);
    if (el === hovered) return;
    hovered = el;
    post({ type: "unframed:edit:hover", element: el === null ? null : reportOf(el) });
    schedule();
  };

  const block = (event: EditEvent) => {
    if (!listening || (editing !== null && event.target === editing.el)) return;
    event.preventDefault();
  };

  const pickElement = (el: EditElement | null, gesture: { additive: boolean; deepest: boolean; clicks: number }) => {
    if (el !== null && isCopy(el)) picked.set(validId(el)!, el);
    const levels = el === null || isCopy(el) ? undefined : levelsOf(el);
    post({
      type: "unframed:edit:pick",
      element: el === null ? null : reportOf(el, true),
      additive: gesture.additive,
      ...(levels === undefined ? {} : { levels, deepest: gesture.deepest, clicks: gesture.clicks }),
    });
  };

  let press: { x: number; y: number; key: string; started: boolean } | null = null;
  let swallowClick = false;
  const selectedAround = (el: EditElement | null): EditElement | null => {
    for (let e: EditElement | null = el; e && e !== doc.body; e = e.parentElement) {
      const id = e.getAttribute("data-hf-id");
      if (id !== null && selection.includes(id)) return e;
    }
    return null;
  };
  const onPress = (event: EditEvent) => {
    block(event);
    if (!stamp || !listening || editing !== null || (event.button ?? 0) !== 0 || event.shiftKey || event.metaKey || event.ctrlKey || event.altKey) return;
    const el = selectedAround(targetOf(event));
    press = el === null ? null : { x: event.clientX ?? 0, y: event.clientY ?? 0, key: keyOf(el), started: false };
  };
  let pointerAt: { x: number; y: number } | null = null;
  let pointerFrame: unknown = null;
  const onPointer = (event: EditEvent) => {
    if (!stamp || !listening) return;
    pointerAt = { x: event.clientX ?? 0, y: event.clientY ?? 0 };
    if (pointerFrame !== null) return;
    pointerFrame = win.requestAnimationFrame(() => {
      pointerFrame = null;
      if (pointerAt !== null) post({ type: "unframed:edit:pointer", x: pointerAt.x, y: pointerAt.y });
    });
  };
  const onDrag = (event: EditEvent) => {
    if (press === null) return;
    const x = event.clientX ?? 0;
    const y = event.clientY ?? 0;
    if (!press.started) {
      if (Math.abs(x - press.x) + Math.abs(y - press.y) < 4) return;
      press.started = true;
      post({ type: "unframed:edit:drag", phase: "start", key: press.key, x: press.x, y: press.y });
    }
    post({ type: "unframed:edit:drag", phase: "move", key: press.key, x, y });
  };
  const onRelease = (event: EditEvent) => {
    const held = press;
    press = null;
    if (held === null || !held.started) return;
    swallowClick = true;
    win.setTimeout(() => {
      swallowClick = false;
    }, 0);
    post({ type: "unframed:edit:drag", phase: "end", key: held.key, x: event.clientX ?? held.x, y: event.clientY ?? held.y });
  };

  const onClick = (event: EditEvent) => {
    if (!listening) return;
    if (editing !== null && event.target === editing.el) return;
    event.preventDefault();
    if (swallowClick) {
      swallowClick = false;
      return;
    }
    const el = hoverTarget(targetOf(event));
    if (win.focus) win.focus();
    pickElement(el, { additive: event.shiftKey === true, deepest: event.metaKey === true || event.ctrlKey === true, clicks: event.detail ?? 1 });
  };

  const WORD = /[\p{L}\p{N}_'’-]/u;
  const selectWordAt = (el: EditElement, x: number, y: number) => {
    const caretAt = (doc as unknown as { caretRangeFromPoint?: (x: number, y: number) => { startContainer: { nodeType: number; nodeValue: string | null }; startOffset: number } | null }).caretRangeFromPoint;
    const caret = typeof caretAt === "function" ? caretAt.call(doc, x, y) : null;
    const node = caret?.startContainer;
    const selected = win.getSelection?.();
    if (caret === null || caret === undefined || node === undefined || node.nodeType !== 3 || !doc.createRange || !selected || !Array.from(el.childNodes).includes(node as never)) {
      selectText(el, false);
      return;
    }
    const text = node.nodeValue ?? "";
    let start = caret.startOffset;
    let end = start;
    while (start > 0 && WORD.test(text.charAt(start - 1))) start--;
    while (end < text.length && WORD.test(text.charAt(end))) end++;
    const range = doc.createRange() as unknown as { setStart(node: unknown, offset: number): void; setEnd(node: unknown, offset: number): void };
    range.setStart(node, start);
    range.setEnd(node, end);
    selected.removeAllRanges();
    selected.addRange(range);
  };
  const beginInline = (el: EditElement, x: number, y: number) => {
    const id = validId(el);
    if (id === null) return;
    const nodes = Array.from(el.childNodes) as unknown as Array<{ nodeType: number; nodeValue: string | null }>;
    const only = nodes.length === 1 && nodes[0]!.nodeType === 3 ? nodes[0]! : null;
    touch(el, "text", () => {
      const value = only === null ? el.textContent : only.nodeValue;
      return () => {
        if (only === null) el.textContent = value;
        else only.nodeValue = value;
      };
    });
    editing = { el, id, original: el.textContent };
    showSheet(false);
    el.setAttribute("contenteditable", "plaintext-only");
    if (el.addEventListener) el.addEventListener("blur", onBlur);
    if (el.focus) el.focus();
    selectWordAt(el, x, y);
    post({ type: "unframed:edit:textStart", id, inline: true });
  };

  const onDoubleClick = (event: EditEvent) => {
    if (!listening || editing !== null) return;
    if (stamp) {
      const el = hoverTarget(targetOf(event));
      const id = el === null ? null : el.getAttribute("data-hf-id");
      if (el === null || id === null || !selection.includes(id) || !textOnly(el)) return;
      event.preventDefault();
      if (win.focus) win.focus();
      beginInline(el, event.clientX ?? 0, event.clientY ?? 0);
      return;
    }
    if (sourceOf() !== undefined) return;
    const el = hoverTarget(event.target);
    const id = el === null ? null : validId(el);
    if (el === null || id === null || !textOnly(el)) return;
    event.preventDefault();
    if (win.focus) win.focus();
    if (pendingText !== null) win.clearTimeout(pendingText.timer);
    const pending: { id: string; keys: HeldKey[]; timer: unknown } = { id, keys: [], timer: null };
    pending.timer = win.setTimeout(() => {
      if (pendingText === pending) pendingText = null;
    }, TEXT_ANSWER_MS);
    pendingText = pending;
    post({ type: "unframed:edit:textStart", id });
  };

  const endEdit = (save: boolean) => {
    if (editing === null) return;
    const { el, id } = editing;
    const text = el.textContent;
    editing = null;
    showSheet(listening);
    el.removeAttribute("contenteditable");
    if (el.removeEventListener) el.removeEventListener("blur", onBlur);
    if (save) post({ type: "unframed:edit:text", id, text });
  };

  const onBlur = () => endEdit(true);

  const beginEdit = (id: string) => {
    const el = doc.querySelector('[data-hf-id="' + id + '"]');
    if (el === null || validId(el) !== id || !textOnly(el) || isLocked(el)) return;
    touch(el, "text", () => {
      const value = el.textContent;
      return () => {
        el.textContent = value;
      };
    });
    editing = { el, id, original: el.textContent };
    showSheet(false);
    el.setAttribute("contenteditable", "plaintext-only");
    if (el.addEventListener) el.addEventListener("blur", onBlur);
    selectText(el, false);
    if (el.focus) el.focus();
  };

  const selectText = (el: EditElement, atEnd: boolean) => {
    if (!doc.createRange || !win.getSelection) return;
    const range = doc.createRange();
    range.selectNodeContents(el);
    if (atEnd && range.collapse) range.collapse(false);
    const selected = win.getSelection();
    if (selected) {
      selected.removeAllRanges();
      selected.addRange(range);
    }
  };

  const replay = (keys: HeldKey[]) => {
    const active = editing;
    if (active === null || keys.length === 0) return;
    const el = active.el;
    let text = el.textContent ?? "";
    let whole = true;
    for (const held of keys) {
      if (held.key === "Escape") {
        el.textContent = active.original;
        endEdit(false);
        return;
      }
      if (held.key === "Enter" && !held.shiftKey) {
        el.textContent = text;
        endEdit(true);
        return;
      }
      if (held.metaKey || held.ctrlKey) continue;
      if (held.key === "Backspace") text = whole ? "" : text.slice(0, -1);
      else if (held.key.length === 1) text = (whole ? "" : text) + held.key;
      else continue;
      whole = false;
    }
    el.textContent = text;
    selectText(el, true);
  };

  const typingIn = (event: EditEvent): boolean => {
    const target = event.target as { tagName?: string; isContentEditable?: boolean } | null;
    return target?.isContentEditable === true || target?.tagName === "INPUT" || target?.tagName === "TEXTAREA" || target?.tagName === "SELECT";
  };

  const SHIELDED = [
    "pointerdown", "pointerup", "pointermove", "pointercancel", "pointerover", "pointerout", "mousedown", "mouseup", "mousemove", "mouseover", "mouseout",
    "pointerenter", "pointerleave", "mouseenter", "mouseleave",
    "click", "auxclick", "dblclick", "contextmenu", "dragstart", "touchstart", "touchmove", "touchend", "touchcancel",
  ];
  const replayed = (event: EditEvent): boolean =>
    win.__unframedReplaying === true && ((event.isTrusted === false && (SHIELDED.includes(event.type) || event.type === "keydown" || event.type === "keyup")) || event.type === "submit");
  const onKey = (event: EditEvent) => {
    if (listening && replayed(event)) return;
    if (!listening) {
      if (KEYS_FORWARDED.includes(event.key) && !typingIn(event)) post({ type: "unframed:edit:key", key: event.key, shift: event.shiftKey === true, meta: event.metaKey === true, ctrl: event.ctrlKey === true });
      return;
    }
    if (editing === null && pendingText !== null) {
      event.preventDefault();
      pendingText.keys.push({ key: event.key, shiftKey: event.shiftKey === true, metaKey: event.metaKey === true, ctrlKey: event.ctrlKey === true });
      return;
    }
    if (editing !== null) {
      if (event.key === "Escape" && stamp) {
        event.preventDefault();
        const el = editing.el;
        endEdit(true);
        if (el.blur) el.blur();
      } else if (event.key === "Escape") {
        event.preventDefault();
        editing.el.textContent = editing.original;
        endEdit(false);
      } else if (event.key === "Enter") {
        event.preventDefault();
        if (event.shiftKey) return;
        const el = editing.el;
        endEdit(true);
        if (el.blur) el.blur();
      }
      return;
    }
    event.preventDefault();
    const undo = (event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "z";
    const transport = win.__timelines !== undefined && TRANSPORT_KEYS.includes(event.key);
    if (stamp || KEYS_FORWARDED.includes(event.key) || event.key === "Enter" || undo || transport) {
      post({ type: "unframed:edit:key", key: event.key, shift: event.shiftKey === true, meta: event.metaKey === true, ctrl: event.ctrlKey === true, ...(stamp ? { alt: event.altKey === true, code: event.code ?? "", repeat: event.repeat === true } : {}) });
    }
  };
  const onKeyUp = (event: EditEvent) => {
    if (stamp && listening && editing === null && !replayed(event)) post({ type: "unframed:edit:keyup", key: event.key, code: event.code ?? "", shift: event.shiftKey === true, meta: event.metaKey === true, ctrl: event.ctrlKey === true, alt: event.altKey === true });
  };

  const onContext = (event: EditEvent) => {
    if (!stamp || !listening || editing !== null) return;
    event.preventDefault();
    const el = hoverTarget(targetOf(event));
    post({ type: "unframed:edit:context", x: event.clientX ?? 0, y: event.clientY ?? 0, id: el === null ? null : validId(el), element: el === null ? null : reportOf(el, true) });
  };

  const noSelect = (event: EditEvent) => {
    for (let node: EditElement | null = event.target; node; node = node.parentElement) if (editing !== null && node === editing.el) return;
    event.preventDefault();
  };

  const LISTENERS: Array<[string, (event: EditEvent) => void]> = [
    ["contextmenu", onContext],
    ["pointermove", onMove],
    ["pointermove", onDrag],
    ["pointermove", onPointer],
    ["pointerup", onRelease],
    ["mousedown", block],
    ["pointerdown", onPress],
    ["dragstart", block],
    ["selectstart", noSelect],
    ["submit", block],
    ["click", onClick],
    ["dblclick", onDoubleClick],
  ];

  const listen = (on: boolean) => {
    if (on === listening) return;
    listening = on;
    showSheet(on && editing === null);
    if (!on && pendingText !== null) {
      win.clearTimeout(pendingText.timer);
      pendingText = null;
    }
    if (!on) press = null;
    if (!stamp)
      for (const [type, handler] of LISTENERS) {
        if (on) doc.addEventListener(type, handler, true);
        else doc.removeEventListener(type, handler, true);
      }
    if (!on && hovered !== null) {
      hovered = null;
      post({ type: "unframed:edit:hover", element: null });
    }
  };

  const shield = (event: EditEvent) => {
    if (!listening || replayed(event)) return;
    for (const [type, handler] of LISTENERS) if (type === event.type) handler(event);
    if (event.stopImmediatePropagation) event.stopImmediatePropagation();
  };
  if (stamp) for (const type of new Set([...SHIELDED, ...LISTENERS.map(([type]) => type)])) win.addEventListener(type, shield, true);
  const onWheel = (event: EditEvent) => {
    if (!listening || replayed(event)) return;
    event.preventDefault();
    if (event.stopImmediatePropagation) event.stopImmediatePropagation();
    post({ type: "unframed:edit:wheel", x: event.clientX ?? 0, y: event.clientY ?? 0, dx: event.deltaX ?? 0, dy: event.deltaY ?? 0, mode: event.deltaMode ?? 0, shift: event.shiftKey === true, meta: event.metaKey === true, ctrl: event.ctrlKey === true, alt: event.altKey === true });
  };
  if (stamp) win.addEventListener("wheel", onWheel, { capture: true, passive: false });

  let tweenFrame: unknown = null;
  const keyframePercents = (vars: Record<string, unknown>): number[] => {
    const steps = vars.keyframes;
    if (Array.isArray(steps)) return steps.map((_, index) => (steps.length > 1 ? Math.round((index / (steps.length - 1)) * 100) : 0));
    if (typeof steps === "object" && steps !== null) return Object.keys(steps).map((key) => parseFloat(key)).filter((value) => Number.isFinite(value));
    return [];
  };
  let tweenWaits = 0;
  const reportTweens = () => {
    tweenFrame = null;
    const found: unknown[] = [];
    const timelines = win.__timelines;
    if (typeof timelines !== "object" || timelines === null) {
      if (tweenWaits < 50) {
        tweenWaits += 1;
        win.setTimeout(reportTweens, 100);
      }
      return;
    }
    tweenWaits = 0;
    for (const timeline of Object.values(timelines)) {
      const tl = timeline as { getChildren?: (nested: boolean, tweens: boolean, timelines: boolean) => unknown[] };
      if (typeof tl?.getChildren !== "function") continue;
      for (const tween of tl.getChildren(true, true, false) as Array<{ targets?: () => unknown[]; startTime?: () => number; duration?: () => number; vars?: Record<string, unknown> }>) {
        if (typeof tween.targets !== "function") continue;
        const vars = tween.vars ?? {};
        const targets = tween.targets().filter((target): target is EditElement => typeof target === "object" && target !== null && (target as EditElement).nodeType === 1);
        found.push({
          targets: targets.map((target) => keyOf(target)),
          start: tween.startTime?.() ?? 0,
          duration: tween.duration?.() ?? 0,
          keyframes: keyframePercents(vars),
          props: Object.keys(vars).filter((key) => !GSAP_KEYS.includes(key) && !/^on[A-Z]/.test(key)),
          repeat: typeof vars.repeat === "number" ? vars.repeat : 0,
          yoyo: vars.yoyo === true,
        });
      }
    }
    post({ type: "unframed:edit:tweens", tweens: found });
  };
  const scheduleTweens = () => {
    if (tweenFrame !== null) return;
    tweenFrame = win.requestAnimationFrame(reportTweens);
  };
  if (doc.readyState === "complete") scheduleTweens();
  else win.addEventListener("load", scheduleTweens);

  // Ported from HyperFrames Studio's gsapRuntimePatch, packages/studio/src/hooks/gsapRuntimePatch.ts
  // in HyperFrames 0.8.206 (https://github.com/heygen-com/hyperframes), Copyright 2026 HeyGen, Inc.,
  // licensed under the Apache License, Version 2.0 (THIRD_PARTY_NOTICES).
  interface GsapTween {
    readonly parent: GsapTimeline | null;
    readonly vars: Record<string, unknown>;
    targets(): unknown[];
    startTime(): number;
    duration(value?: number): unknown;
    invalidate?(): void;
    kill(): void;
  }
  interface GsapTimeline {
    getChildren(nested: boolean, tweens: boolean, timelines: boolean): unknown[];
    to(targets: unknown[], vars: Record<string, unknown>, position: number): unknown;
    add(child: GsapTween, position: number): unknown;
    time(): number;
    seek(time: number, suppressEvents: boolean): unknown;
  }
  interface TweenSlot {
    parent: GsapTimeline;
    targets: unknown[];
    start: number;
    duration: number;
    vars: Record<string, unknown>;
  }
  const RELATIVE = /^[+\-*/]=/;
  const touchedTweens = new Map<GsapTween, TweenSlot>();
  const heldTweens = new Map<string, Record<string, unknown>>();

  const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);
  const finiteOrAbsent = (value: unknown): boolean => value === undefined || (typeof value === "number" && Number.isFinite(value));
  const staticValue = (value: unknown): boolean =>
    typeof value === "number" ? Number.isFinite(value) : typeof value === "string" && !RELATIVE.test(value) && !value.includes("random(");

  const timelinesOf = (): GsapTimeline[] => {
    const timelines = win.__timelines;
    if (typeof timelines !== "object" || timelines === null) return [];
    return Object.values(timelines).filter((timeline): timeline is GsapTimeline => typeof (timeline as GsapTimeline)?.getChildren === "function");
  };
  const allTweens = (): GsapTween[] =>
    timelinesOf()
      .flatMap((timeline) => timeline.getChildren(true, true, false) as GsapTween[])
      .filter((tween) => typeof tween.targets === "function");

  const channelsOf = (vars: Record<string, unknown>): string[] => {
    const names = new Set<string>();
    const take = (source: unknown) => {
      if (!isRecord(source)) return;
      for (const key of Object.keys(source)) if (!GSAP_KEYS.includes(key) && key !== "startAt" && key !== "runBackwards" && !/^on[A-Z]/.test(key)) names.add(key);
    };
    take(vars);
    take(vars.startAt);
    const steps = Array.isArray(vars.keyframes) ? vars.keyframes : isRecord(vars.keyframes) ? Object.values(vars.keyframes) : [];
    for (const step of steps) take(step);
    return [...names].sort();
  };

  const findTween = (selector: string, channels: string[]): GsapTween | null => {
    const target = resolveKey(selector);
    if (target === null) return null;
    const wanted = channels.join("|");
    const matches = allTweens().filter((tween) => tween.targets().includes(target) && channelsOf(tween.vars).join("|") === wanted);
    return matches.length === 1 ? (matches[0] ?? null) : null;
  };

  const orderFlips = (tween: GsapTween, start: number, channels: string[]): boolean => {
    const own = tween.targets();
    const at = tween.startTime();
    return allTweens().some((other) => {
      if (other === tween || !other.targets().some((target) => own.includes(target))) return false;
      if (!channelsOf(other.vars).some((channel) => channels.includes(channel))) return false;
      const otherStart = other.startTime();
      return (at - otherStart) * (start - otherStart) < 0;
    });
  };

  const copyVars = (vars: Record<string, unknown>): Record<string, unknown> => {
    const copy: Record<string, unknown> = { ...vars };
    const copyStep = (step: unknown): unknown => (isRecord(step) ? { ...step } : step);
    if (isRecord(vars.startAt)) copy.startAt = copyStep(vars.startAt);
    if (Array.isArray(vars.keyframes)) copy.keyframes = vars.keyframes.map(copyStep);
    else if (isRecord(vars.keyframes)) copy.keyframes = Object.fromEntries(Object.entries(vars.keyframes).map(([key, step]) => [key, copyStep(step)]));
    return copy;
  };

  const arrayIndex = (steps: unknown[], at: number): number => {
    const pct = Math.round(at * 100);
    return steps.findIndex((_, index) => (steps.length > 1 ? Math.round((index / (steps.length - 1)) * 100) : 0) === pct);
  };
  const placeOf = (vars: Record<string, unknown>, at: number): "holder" | "array" | "object" | null => {
    if (Array.isArray(vars.keyframes)) return arrayIndex(vars.keyframes, at) === -1 ? null : "array";
    if (isRecord(vars.keyframes)) return "object";
    if (at === 1) return vars.runBackwards === true ? null : "holder";
    if (at === 0) return vars.runBackwards === true || isRecord(vars.startAt) ? "holder" : null;
    return null;
  };
  const writeAt = (vars: Record<string, unknown>, at: number, props: Record<string, unknown>): void => {
    if (Array.isArray(vars.keyframes)) {
      const step = vars.keyframes[arrayIndex(vars.keyframes, at)];
      if (isRecord(step)) Object.assign(step, props);
      return;
    }
    if (isRecord(vars.keyframes)) {
      const pct = Math.round(at * 100);
      const map = vars.keyframes;
      const key = Object.keys(map).find((each) => Math.abs(parseFloat(each) - pct) < 0.05) ?? pct + "%";
      map[key] = { ...(isRecord(map[key]) ? map[key] : {}), ...props };
      return;
    }
    const holder = at === 0 && vars.runBackwards !== true ? vars.startAt : vars;
    if (isRecord(holder)) Object.assign(holder, props);
  };

  const remember = (tween: GsapTween): TweenSlot => {
    const known = touchedTweens.get(tween);
    if (known !== undefined) return known;
    const slot: TweenSlot = { parent: tween.parent as GsapTimeline, targets: tween.targets(), start: tween.startTime(), duration: tween.duration() as number, vars: copyVars(tween.vars) };
    touchedTweens.set(tween, slot);
    return slot;
  };

  const applyTween = (patch: Record<string, unknown>): boolean => {
    const change = isRecord(patch.change) ? patch.change : {};
    const values = isRecord(change.values) ? change.values : null;
    const channels = Array.isArray(patch.channels) && patch.channels.every((each) => typeof each === "string") ? (patch.channels as string[]) : null;
    if (typeof patch.selector !== "string" || channels === null) return false;
    if (!finiteOrAbsent(change.start) || !finiteOrAbsent(change.duration) || !finiteOrAbsent(change.stagger)) return false;
    if (change.ease !== undefined && !(typeof change.ease === "string" && staticValue(change.ease))) return false;
    if (values !== null && (typeof values.at !== "number" || !Number.isFinite(values.at) || values.at < 0 || values.at > 1 || !isRecord(values.props) || !Object.values(values.props).every(staticValue))) return false;
    const rebuild = change.ease !== undefined || change.stagger !== undefined;
    if (values === null && change.start === undefined && change.duration === undefined && !rebuild) return false;
    const at = values !== null ? (values.at as number) : 0;
    const props = values !== null ? (values.props as Record<string, unknown>) : {};

    const tween = findTween(patch.selector, channels);
    if (tween === null || tween.parent === null) return false;
    const vars = tween.vars;
    if ("motionPath" in vars) return false;
    const place = values === null ? "holder" : placeOf(vars, at);
    if (place === null) return false;
    if (change.start !== undefined && orderFlips(tween, change.start as number, channels)) return false;

    const parent = tween.parent;
    const slot = remember(tween);
    const targets = tween.targets();
    const start = change.start !== undefined ? (change.start as number) : tween.startTime();
    if (rebuild || place === "object") {
      const next = copyVars(vars);
      if (values !== null) writeAt(next, at, props);
      if (change.ease !== undefined) next.ease = change.ease;
      if (change.stagger !== undefined) next.stagger = change.stagger;
      if (change.duration !== undefined) next.duration = change.duration;
      const before = new Set(parent.getChildren(false, true, false));
      tween.kill();
      parent.to(targets, next, start);
      const fresh = parent.getChildren(false, true, false).find((each) => !before.has(each)) as GsapTween | undefined;
      touchedTweens.delete(tween);
      if (fresh !== undefined) touchedTweens.set(fresh, slot);
      return true;
    }
    if (values !== null) {
      writeAt(vars, at, props);
      tween.invalidate?.();
    }
    if (change.start !== undefined) parent.add(tween, start);
    if (change.duration !== undefined) tween.duration(change.duration as number);
    return true;
  };

  const seekNow = (): void => {
    const player = win.__player;
    if (typeof player?.getTime === "function" && typeof player.seek === "function") {
      player.seek(player.getTime());
      return;
    }
    for (const timeline of timelinesOf()) timeline.seek(timeline.time(), false);
  };

  const holdKey = (patch: Record<string, unknown>): string => {
    const change = isRecord(patch.change) ? patch.change : {};
    const values = isRecord(change.values) ? change.values : null;
    return JSON.stringify([
      patch.selector,
      Array.isArray(patch.channels) ? [...patch.channels].sort() : [],
      Object.keys(change).sort(),
      values === null ? null : [values.at, isRecord(values.props) ? Object.keys(values.props).sort() : []],
    ]);
  };

  const restoreTweens = (): void => {
    const slots = [...touchedTweens];
    touchedTweens.clear();
    for (const [tween, slot] of slots) {
      if (tween.parent !== null) tween.kill();
      slot.parent.to(slot.targets, { ...slot.vars, duration: slot.duration }, slot.start);
    }
    if (slots.length > 0) seekNow();
  };

  win.unframedDialsApplied = () => {
    touchedTweens.clear();
    let applied = false;
    for (const patch of heldTweens.values()) applied = applyTween(patch) || applied;
    if (applied) seekNow();
    scheduleTweens();
  };

  const touch = (el: EditElement, key: string, capture: () => () => void) => {
    let slots = originals.get(el);
    if (slots === undefined) {
      slots = new Map();
      originals.set(el, slots);
    }
    if (!slots.has(key)) slots.set(key, capture());
  };

  const touchStyle = (el: EditElement, property: string) =>
    touch(el, "style:" + property, () => {
      const value = el.style.getPropertyValue(property);
      const priority = el.style.getPropertyPriority(property);
      return () => {
        if (value === "") el.style.removeProperty(property);
        else el.style.setProperty(property, value, priority);
      };
    });

  const touchAttribute = (el: EditElement, name: string) =>
    touch(el, "attr:" + name, () => {
      const value = el.getAttribute(name);
      return () => {
        if (value === null) el.removeAttribute(name);
        else el.setAttribute(name, value);
      };
    });

  const byId = (id: string): EditElement | null => {
    const el = doc.querySelector('[data-hf-id="' + id + '"]');
    return el !== null && validId(el) === id ? el : null;
  };

  const importantRuleWins = (el: EditElement, property: string): boolean | undefined => {
    const sheets = (doc as { styleSheets?: ArrayLike<{ cssRules: ArrayLike<unknown> }> }).styleSheets;
    if (sheets === undefined) return undefined;
    const matches = (selector: string): boolean => {
      try {
        return (el as unknown as { matches(selector: string): boolean }).matches(selector);
      } catch {
        return false;
      }
    };
    const walk = (rules: ArrayLike<unknown>): boolean =>
      Array.from(rules).some((rule) => {
        const styled = rule as { selectorText?: unknown; style?: { getPropertyPriority(name: string): string }; cssRules?: ArrayLike<unknown> };
        if (typeof styled.selectorText === "string" && styled.style !== undefined) {
          return styled.style.getPropertyPriority(property) === "important" && matches(styled.selectorText);
        }
        return styled.cssRules !== undefined && walk(styled.cssRules);
      });
    return Array.from(sheets).some((sheet) => {
      try {
        return walk(sheet.cssRules);
      } catch {
        return false;
      }
    });
  };

  const overriddenBy = (el: EditElement, property: string, value: string, before: string): boolean => {
    const important = importantRuleWins(el, property);
    if (important !== undefined) return important;
    const after = win.getComputedStyle(el).getPropertyValue(property);
    const probe = doc.createElement("i");
    probe.style.setProperty(property, value);
    return after === before && after !== probe.style.getPropertyValue(property);
  };

  const clones = new Map<string, EditElement>();
  const dropClone = (key: string) => {
    clones.get(key)?.remove?.();
    clones.delete(key);
  };
  const cloneOf = (el: EditElement): EditElement => {
    const copy = el.cloneNode?.(true) ?? doc.createElement(el.tagName.toLowerCase());
    copy.removeAttribute("data-hf-id");
    for (const inner of Array.from(copy.querySelectorAll?.("[data-hf-id]") ?? [])) inner.removeAttribute("data-hf-id");
    copy.setAttribute("data-uf-clone", "");
    return copy;
  };
  const siblingsOf = (el: EditElement): EditElement[] =>
    el.parentElement === null ? [] : Array.from(el.parentElement.children).filter((child) => pickable(child) && child.getAttribute("data-uf-clone") === null);
  const moveTo = (el: EditElement, to: number) => {
    const parent = el.parentElement;
    const list = siblingsOf(el);
    if (parent === null || !list.includes(el)) return;
    const order = list.filter((child) => child !== el);
    order.splice(Math.max(0, Math.min(order.length, Math.round(to))), 0, el);
    if (/flex|grid/.test(win.getComputedStyle(parent).getPropertyValue("display"))) {
      order.forEach((child, index) => {
        touchStyle(child, "order");
        child.style.setProperty("order", String(index));
      });
      return;
    }
    const key = validId(el) + ":move";
    dropClone(key);
    touchStyle(el, "display");
    el.style.setProperty("display", "none", "important");
    const copy = cloneOf(el);
    const next = order[order.indexOf(el) + 1];
    const after = list[list.length - 1]!;
    parent.insertBefore?.(copy, next ?? after.nextSibling ?? null);
    clones.set(key, copy);
    touch(el, "clone:move", () => () => dropClone(key));
  };

  const applyPatch = (patch: Record<string, unknown>, flags: Map<EditElement, boolean>) => {
    const el = typeof patch.elementId === "string" ? byId(patch.elementId) : null;
    if (el === null) return;
    if (patch.type === "style" && typeof patch.property === "string") {
      const property = patch.property;
      const value = typeof patch.value === "string" ? patch.value : null;
      const before = win.getComputedStyle(el).getPropertyValue(property);
      touchStyle(el, property);
      if (value === null) el.style.removeProperty(property);
      else el.style.setProperty(property, value);
      const overridden = value !== null && overriddenBy(el, property, value, before);
      flags.set(el, flags.get(el) === true || overridden);
    } else if (patch.type === "text" && typeof patch.text === "string") {
      const nodes = Array.from(el.childNodes) as unknown as Array<{ nodeType: number; nodeValue: string | null }>;
      const only = stamp && nodes.length === 1 && nodes[0]!.nodeType === 3 ? nodes[0]! : null;
      touch(el, "text", () => {
        const value = only === null ? el.textContent : only.nodeValue;
        return () => {
          if (only === null) el.textContent = value;
          else only.nodeValue = value;
        };
      });
      if (only === null) el.textContent = patch.text;
      else only.nodeValue = patch.text;
      flags.set(el, flags.get(el) === true);
    } else if (patch.type === "hide" && typeof patch.hidden === "boolean") {
      if (patch.hidden) {
        touchStyle(el, "display");
        el.style.setProperty("display", "none", "important");
      } else {
        const restore = originals.get(el)?.get("style:display");
        if (restore !== undefined) {
          restore();
          originals.get(el)?.delete("style:display");
        } else if (el.style.getPropertyValue("display") === "none" && el.style.getPropertyPriority("display") === "important") {
          el.style.removeProperty("display");
        }
      }
      flags.set(el, flags.get(el) === true);
    } else if (stamp && patch.type === "move" && typeof patch.to === "number") {
      moveTo(el, patch.to);
      flags.set(el, flags.get(el) === true);
    } else if (stamp && patch.type === "duplicate") {
      const key = validId(el) + ":duplicate";
      dropClone(key);
      const copy = cloneOf(el);
      el.parentElement?.insertBefore?.(copy, el.nextSibling ?? null);
      clones.set(key, copy);
      touch(el, "clone:duplicate", () => () => dropClone(key));
      flags.set(el, flags.get(el) === true);
    } else if (stamp && patch.type === "remove") {
      touchStyle(el, "display");
      el.style.setProperty("display", "none", "important");
      flags.set(el, flags.get(el) === true);
    } else if (stamp && patch.type === "wrap") {
      const key = validId(el) + ":wrap";
      dropClone(key);
      const wrapper = doc.createElement("div");
      wrapper.setAttribute("data-uf-clone", "");
      wrapper.style.setProperty("display", "flex");
      wrapper.style.setProperty("flex-direction", "column");
      wrapper.insertBefore?.(cloneOf(el), null);
      el.parentElement?.insertBefore?.(wrapper, el);
      clones.set(key, wrapper);
      touchStyle(el, "display");
      el.style.setProperty("display", "none", "important");
      touch(el, "clone:wrap", () => () => dropClone(key));
      flags.set(el, flags.get(el) === true);
    } else if (patch.type === "attribute" && typeof patch.name === "string") {
      touchAttribute(el, patch.name);
      if (typeof patch.value === "string") el.setAttribute(patch.name, patch.value);
      else el.removeAttribute(patch.name);
      flags.set(el, flags.get(el) === true);
    } else if (patch.type === "image" && typeof patch.file === "string") {
      if (patch.target === "background") {
        touchStyle(el, "background-image");
        el.style.setProperty("background-image", 'url("' + patch.file + '")');
      } else {
        touchAttribute(el, "src");
        touchAttribute(el, "srcset");
        touchAttribute(el, "sizes");
        el.setAttribute("src", patch.file);
        el.removeAttribute("srcset");
        el.removeAttribute("sizes");
      }
      flags.set(el, flags.get(el) === true);
    }
  };

  const declarationOf = (): unknown => {
    const script = doc.querySelector('script[data-uf-component]');
    if (script === null || script.textContent === null) return null;
    try {
      return JSON.parse(script.textContent);
    } catch {
      return null;
    }
  };

  const treeOf = (el: EditElement): { id: string | null; selector: string; tag: string; children: unknown[]; path?: string; name?: string } => ({
    id: validId(el),
    selector: selectorOf(el),
    tag: el.tagName.toLowerCase(),
    ...screenFields(el),
    children: Array.from(el.children).filter(pickable).map(treeOf),
  });

  const hitAt = (x: number, y: number) => {
    let el: EditElement | null = elementAt(x, y);
    while (el && el !== doc.body) {
      const tag = el.tagName.toLowerCase();
      const background = win.getComputedStyle(el).getPropertyValue("background-image");
      if (tag === "img" || (background !== "" && background !== "none")) {
        const id = validId(el);
        if (id === null || isLocked(el)) return { elementId: null, target: null, box: null };
        return { elementId: id, target: tag === "img" ? "src" : "background", box: boxOf(el) };
      }
      el = el.parentElement;
    }
    return { elementId: null, target: null, box: null };
  };

  win.addEventListener("message", (event) => {
    if (event.source !== win.parent) return;
    if (event.origin !== win.location.origin && !LOOPBACK.test(event.origin)) return;
    const data = event.data as Record<string, unknown> | null;
    if (typeof data !== "object" || data === null || typeof data.type !== "string") return;
    const type = data.type;
    if (type === "unframed:dials:set") {
      if (selection.length > 0) reportSelection();
      return;
    }
    if (!type.startsWith("unframed:edit:")) return;
    peer = event.origin;
    if (type === "unframed:edit:hello") {
      if (typeof data.scroll === "object" && data.scroll !== null) {
        const at = data.scroll as { x?: unknown; y?: unknown };
        restoreScroll(at.x, at.y);
      }
      post({ type: "unframed:edit:ready" });
    } else if (type === "unframed:edit:tweens") {
      tweenWaits = 0;
      win.setTimeout(reportTweens, 0);
    } else if (type === "unframed:edit:mode") {
      locked = Array.isArray(data.locked) ? data.locked.filter((id): id is string => typeof id === "string") : [];
      listen(data.mode === "edit");
    } else if (type === "unframed:edit:select") {
      selection = Array.isArray(data.ids) ? data.ids.filter((id): id is string => typeof id === "string") : [];
      reportSelection();
    } else if (type === "unframed:edit:selectMatching" && typeof data.selector === "string") {
      post({ type: "unframed:edit:matched", ids: idsMatching(data.selector) });
    } else if (type === "unframed:edit:hover") {
      external = typeof data.id === "string" ? resolveKey(data.id) : null;
      schedule();
    } else if (type === "unframed:edit:patch") {
      const flags = new Map<EditElement, boolean>();
      let tweened = false;
      for (const patch of Array.isArray(data.patches) ? data.patches : []) {
        if (typeof patch !== "object" || patch === null) continue;
        const record = patch as Record<string, unknown>;
        if (record.kind === "tween") {
          heldTweens.set(holdKey(record), record);
          tweened = applyTween(record) || tweened;
        } else applyPatch(record, flags);
      }
      if (tweened) seekNow();
      const elements = Array.from(flags.keys()).map((el) => {
        const id = validId(el);
        const shown = id === null || cellOf(el) !== null ? el : (primaryOf(id) ?? el);
        return { ...reportOf(shown), overridden: flags.get(el) === true };
      });
      post({ type: "unframed:edit:report", elements, families: familiesOf() });
      last = {};
      schedule();
    } else if (type === "unframed:edit:reset") {
      for (const slots of originals.values()) for (const restore of slots.values()) restore();
      originals.clear();
      heldTweens.clear();
      restoreTweens();
      if (selection.length > 0) reportSelection();
    } else if (type === "unframed:edit:textEdit" && typeof data.id === "string") {
      const held = pendingText !== null && pendingText.id === data.id ? pendingText : null;
      if (held !== null) {
        win.clearTimeout(held.timer);
        pendingText = null;
      }
      beginEdit(data.id);
      if (held !== null) replay(held.keys);
    } else if (type === "unframed:edit:tree") {
      post({ type: "unframed:edit:tree", nodes: Array.from(doc.body.children).filter(pickable).map(treeOf), declaration: declarationOf() });
    } else if (type === "unframed:edit:watch") {
      watched = Array.isArray(data.ids) ? data.ids.filter((id): id is string => typeof id === "string") : [];
      last = {};
      schedule();
    } else if (type === "unframed:edit:pickAt" && typeof data.x === "number" && typeof data.y === "number") {
      if (!listening) return;
      pickElement(hoverTarget(elementAt(data.x, data.y)), { additive: data.additive === true, deepest: data.deepest === true, clicks: typeof data.clicks === "number" ? data.clicks : 1 });
    } else if (type === "unframed:edit:hitTest" && typeof data.x === "number" && typeof data.y === "number") {
      post({ type: "unframed:edit:hit", ...hitAt(data.x, data.y) });
    }
  });

  doc.addEventListener("keydown", onKey, true);
  doc.addEventListener("keyup", onKeyUp, true);
  if (!stamp || typeof win.unframedEditPeer === "string") post({ type: "unframed:edit:ready" });
}

export const editBridgeSource = (options: { readonly stamp?: boolean } = {}): string =>
  [
    "/* unframed-edit.js: generated by Unframed and rewritten on every write. Do not edit it here: changes are lost. */",
    `(${installEditBridge.toString()})(window, ${JSON.stringify(BRIDGE_PROPERTIES)}, ${JSON.stringify(NON_ELEMENT_TAGS)}, ${options.stamp === true});`,
    "",
  ].join("\n");
