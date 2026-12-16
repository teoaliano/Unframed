import { fontFamilyKey, hasPseudoClass, RecentMap, resolvedSelector, rootSelectors, scopedFamilyName, scopeFontFamilies, scopeFontShorthand, selectorSpecificity, splitPseudoElement, splitSelectorList } from "@unframed/domain";

export interface PreparedPageCopy {
  readonly template: HTMLTemplateElement;
  readonly sheet: CSSStyleSheet;
  readonly shadows: ReadonlyArray<CSSStyleSheet>;
  readonly fonts: ReadonlyArray<string>;
}

export interface PageCopySize {
  readonly w: number;
  readonly h: number;
}

const BASE_CSS = `
@layer uf-base {
:where([data-uf-html]) { all: initial; display: block; color: CanvasText; }
:where([data-uf-body]) { display: block; margin: 8px; }
:where(dialog[data-uf-modal]) { position: fixed; inset-block: 0; max-width: calc(100% - 6px - 2em); max-height: calc(100% - 6px - 2em); overflow: auto; z-index: 2147483647; }
:where([data-uf-popover-open]) { display: block; z-index: 2147483646; }
}
`;

const STILL_CSS = `
*, *::before, *::after {
  animation-duration: 0s !important;
  animation-delay: 0s !important;
  animation-iteration-count: 1 !important;
  animation-fill-mode: both !important;
  transition: none !important;
  caret-color: transparent !important;
}
`;

const DROPPED = "script, iframe, frame, frameset, object, embed, link, meta, base, style, noscript, title";
const URL_ATTRIBUTES = new Set(["href", "src", "action", "formaction", "xlink:href", "poster", "data", "background"]);
const HAS = "data-uf-has";
const UNRESOLVED = /:host|:scope|&/i;
const PARTS = /(?<![\w./-])parts\/([0-9a-f]{40}(?:\.[A-Za-z0-9]+)?)/g;

const PREPARED_LIMIT = 48;

const roots = new WeakMap<HTMLElement, ShadowRoot>();
const fontRules = new Map<string, { readonly rule: CSSRule; holders: number }>();
let fontSheet: CSSStyleSheet | undefined;
let baseSheet: CSSStyleSheet | undefined;
let stillSheet: CSSStyleSheet | undefined;

type Families = ReadonlyMap<string, string>;

const constructed = (text: string): CSSStyleSheet => {
  const sheet = new CSSStyleSheet();
  sheet.replaceSync(text);
  return sheet;
};

const holdFonts = (copy: PreparedPageCopy): void => {
  for (const text of copy.fonts) {
    const held = fontRules.get(text);
    if (held !== undefined) {
      held.holders++;
      continue;
    }
    if (fontSheet === undefined) {
      fontSheet = new CSSStyleSheet();
      document.adoptedStyleSheets = [...document.adoptedStyleSheets, fontSheet];
    }
    try {
      const rule = fontSheet.cssRules[fontSheet.insertRule(text, fontSheet.cssRules.length)]!;
      fontRules.set(text, { rule, holders: 1 });
    } catch {
      continue;
    }
  }
};

const releaseFonts = (copy: PreparedPageCopy): void => {
  for (const text of copy.fonts) {
    const held = fontRules.get(text);
    if (held === undefined || --held.holders > 0) continue;
    fontRules.delete(text);
    const index = fontSheet === undefined ? -1 : Array.from(fontSheet.cssRules).indexOf(held.rule);
    if (index >= 0) fontSheet!.deleteRule(index);
  }
};

const prepared = new RecentMap<string, Promise<PreparedPageCopy>>(PREPARED_LIMIT, (dropped) => {
  dropped.then(releaseFonts, () => undefined);
});

interface Registered {
  readonly name: string;
  readonly inherits: boolean;
  readonly initial: string;
}

const registeredDefaults = (registered: ReadonlyArray<Registered>, root: string): string => {
  const each = (inherits: boolean) =>
    registered
      .filter((property) => property.inherits === inherits)
      .map((property) => `${property.name}: ${property.initial};`)
      .join(" ");
  const local = each(false);
  const inherited = each(true);
  return `@layer uf-registered { ${local === "" ? "" : `*, ::before, ::after, ::backdrop { ${local} }`} ${inherited === "" ? "" : `${root} { ${inherited} }`} }`;
};

const fallBack = (sheet: CSSStyleSheet, registered: ReadonlyArray<Registered>, root: string): void => {
  if (registered.length === 0) return;
  try {
    sheet.insertRule(registeredDefaults(registered, root), 0);
  } catch {
    return;
  }
};

const faceDescriptors = (rule: CSSFontFaceRule): string => {
  let body = "";
  for (const name of Array.from(rule.style)) {
    if (name !== "font-family") body += ` ${name}: ${rule.style.getPropertyValue(name)};`;
  }
  return body;
};

const declaredFamilies = (list: CSSRuleList, found: Map<string, string[]>): void => {
  for (const rule of Array.from(list)) {
    if (rule instanceof CSSFontFaceRule) {
      const key = fontFamilyKey(rule.style.getPropertyValue("font-family"));
      if (key !== undefined) found.set(key, [...(found.get(key) ?? []), faceDescriptors(rule)]);
    } else if (rule instanceof CSSGroupingRule || rule instanceof CSSStyleRule) declaredFamilies(rule.cssRules, found);
  }
};

const scopedFace = (rule: CSSFontFaceRule, families: Families): string | undefined => {
  const key = fontFamilyKey(rule.style.getPropertyValue("font-family"));
  const family = key === undefined ? undefined : families.get(key);
  if (family === undefined) return undefined;
  return `@font-face { font-family: "${family}";${faceDescriptors(rule)} }`;
};

const scopeDeclarations = (style: CSSStyleDeclaration, families: Families): void => {
  if (families.size === 0) return;
  for (const name of Array.from(style)) {
    if (name !== "font-family" && !name.startsWith("--")) continue;
    const value = style.getPropertyValue(name);
    const scoped = scopeFontFamilies(value, families);
    if (scoped !== value) style.setProperty(name, scoped, style.getPropertyPriority(name));
  }
  const font = style.getPropertyValue("font");
  if (style.getPropertyValue("font-family") !== "" || !/var\(/i.test(font)) return;
  const scoped = scopeFontShorthand(font, families);
  if (scoped !== font) style.setProperty("font", scoped, style.getPropertyPriority("font"));
};

const adapt = (list: CSSRuleList, owner: CSSStyleSheet | CSSGroupingRule, selectors: boolean, families: Families, registered: Registered[], fonts: Set<string>): void => {
  for (let index = list.length - 1; index >= 0; index--) {
    const rule = list[index]!;
    if (rule instanceof CSSFontFaceRule) {
      const face = scopedFace(rule, families);
      if (face !== undefined) fonts.add(face);
      owner.deleteRule(index);
      continue;
    }
    if (rule instanceof CSSPropertyRule) {
      registered.unshift({ name: rule.name, inherits: rule.inherits, initial: rule.initialValue ?? "initial" });
      owner.deleteRule(index);
      continue;
    }
    if (rule instanceof CSSStyleRule) {
      if (selectors) {
        const mapped = rootSelectors(rule.selectorText);
        if (mapped !== rule.selectorText) rule.selectorText = mapped;
      }
      scopeDeclarations(rule.style, families);
    }
    if (rule instanceof CSSGroupingRule || rule instanceof CSSStyleRule) {
      if (rule.cssRules.length > 0) adapt(rule.cssRules, rule as CSSGroupingRule, selectors, families, registered, fonts);
    }
  }
};

const parsedSheet = (text: string): CSSStyleSheet => {
  const sheet = new CSSStyleSheet();
  try {
    sheet.replaceSync(text);
  } catch {
    return new CSSStyleSheet();
  }
  return sheet;
};

const scopeElements = (root: ParentNode, families: Families): void => {
  if (families.size === 0) return;
  for (const element of Array.from(root.querySelectorAll("*"))) {
    if (element instanceof HTMLElement || element instanceof SVGElement) scopeDeclarations(element.style, families);
    const attribute = element.getAttribute("font-family");
    if (attribute !== null) element.setAttribute("font-family", scopeFontFamilies(attribute, families));
    if (element instanceof HTMLTemplateElement) scopeElements(element.content, families);
  }
};

const scriptUrl = (value: string): boolean => /^\s*(javascript|vbscript):/i.test(value.replace(/[\u0000-\u001f]/g, ""));

const sanitise = (root: ParentNode): void => {
  for (const element of Array.from(root.querySelectorAll(DROPPED))) element.remove();
  const own = root instanceof Element ? [root] : [];
  for (const element of [...own, ...Array.from(root.querySelectorAll("*"))]) {
    for (const attribute of Array.from(element.attributes)) {
      const name = attribute.name.toLowerCase();
      if (name.startsWith("on") || name === "autofocus" || name === "srcset" || (URL_ATTRIBUTES.has(name) && scriptUrl(attribute.value))) element.removeAttribute(attribute.name);
    }
    if (element instanceof HTMLTemplateElement) sanitise(element.content);
  }
};

const takeShadows = (root: ParentNode, shadows: CSSStyleSheet[]): void => {
  for (const template of Array.from(root.querySelectorAll("template[shadowrootmode]"))) {
    const content = (template as HTMLTemplateElement).content;
    takeShadows(content, shadows);
    let text = "";
    for (const style of Array.from(content.querySelectorAll("style"))) {
      if (style.parentNode === content) text += style.textContent ?? "";
    }
    template.setAttribute("data-uf-shadow", String(shadows.length));
    template.removeAttribute("shadowrootmode");
    shadows.push(parsedSheet(text));
  }
};

type Matches = (selector: string) => ReadonlyArray<Element> | undefined;

const matchesIn =
  (scope: Element | DocumentFragment): Matches =>
  (selector) => {
    if (UNRESOLVED.test(selector)) return undefined;
    try {
      const found = Array.from(scope.querySelectorAll(selector));
      if (scope instanceof Element && scope.matches(selector)) found.unshift(scope);
      return found;
    } catch {
      return [];
    }
  };

const resolveHas = (list: CSSRuleList, owner: CSSStyleSheet | CSSGroupingRule, matches: Matches, token: () => string): void => {
  for (let index = list.length - 1; index >= 0; index--) {
    const rule = list[index]!;
    if (rule instanceof CSSStyleRule) {
      if (!hasPseudoClass(rule.selectorText)) continue;
      const kept: string[] = [];
      for (const selector of splitSelectorList(rule.selectorText)) {
        const { origin, pseudo } = splitPseudoElement(selector);
        const found = hasPseudoClass(origin) ? matches(origin) : undefined;
        if (found === undefined) {
          kept.push(selector);
          continue;
        }
        if (found.length === 0) continue;
        const name = token();
        for (const element of found) element.setAttribute(HAS, `${element.getAttribute(HAS) ?? ""} ${name}`.trim());
        kept.push(resolvedSelector(HAS, name, selectorSpecificity(origin)) + pseudo);
      }
      if (kept.length === 0) owner.deleteRule(index);
      else rule.selectorText = kept.join(", ");
      continue;
    }
    if (rule instanceof CSSGroupingRule && !rule.cssText.startsWith("@scope")) resolveHas(rule.cssRules, rule, matches, token);
  }
};

const withoutShadows = (scope: ParentNode, run: () => void): void => {
  const held = Array.from(scope.querySelectorAll("template[data-uf-shadow]"), (template) => [template, template.parentNode!, template.nextSibling] as const);
  for (const [template] of held) template.remove();
  try {
    run();
  } finally {
    for (const [template, parent, next] of held.reverse()) parent.insertBefore(template, next);
  }
};

const shadowContents = (scope: ParentNode, found: Map<number, DocumentFragment>): void => {
  for (const template of Array.from(scope.querySelectorAll("template[data-uf-shadow]"))) {
    const content = (template as HTMLTemplateElement).content;
    found.set(Number(template.getAttribute("data-uf-shadow")), content);
    shadowContents(content, found);
  }
};

const resolveStaticHas = (page: Element, sheet: CSSStyleSheet, shadows: ReadonlyArray<CSSStyleSheet>): void => {
  let tokens = 0;
  const token = () => `h${tokens++}`;
  withoutShadows(page, () => resolveHas(sheet.cssRules, sheet, matchesIn(page), token));
  const contents = new Map<number, DocumentFragment>();
  shadowContents(page, contents);
  shadows.forEach((shadow, index) => {
    const content = contents.get(index);
    if (content !== undefined) withoutShadows(content, () => resolveHas(shadow.cssRules, shadow, matchesIn(content), token));
  });
};

const fetchText = async (url: string): Promise<string> => {
  const response = await fetch(url);
  if (!response.ok) throw new Error(`the page copy answered ${response.status}`);
  return response.text();
};

const build = (source: string, partsUrl: string): PreparedPageCopy => {
  const text = source.replace(PARTS, (_, name: string) => `${partsUrl}${name}`);
  const parsed = new DOMParser().parseFromString(text, "text/html");
  let css = "";
  for (const style of Array.from(parsed.head.querySelectorAll("style"))) css += style.textContent ?? "";
  const sheet = parsedSheet(css);
  const shadows: CSSStyleSheet[] = [];
  takeShadows(parsed.body, shadows);
  const declared = new Map<string, string[]>();
  for (const each of [sheet, ...shadows]) declaredFamilies(each.cssRules, declared);
  const families: Families = new Map([...declared].map(([key, faces]) => [key, scopedFamilyName(key, faces)]));
  const registered: Registered[] = [];
  const fonts = new Set<string>();
  adapt(sheet.cssRules, sheet, true, families, registered, fonts);
  fallBack(sheet, registered, "[data-uf-html]");
  const local = registered.filter((property) => !property.inherits);
  for (const shadow of shadows) {
    adapt(shadow.cssRules, shadow, false, families, [], fonts);
    fallBack(shadow, local, ":host");
  }
  const page = parsed.createElement("div");
  for (const attribute of Array.from(parsed.documentElement.attributes)) page.setAttribute(attribute.name, attribute.value);
  page.setAttribute("data-uf-html", "");
  const body = parsed.createElement("div");
  for (const attribute of Array.from(parsed.body.attributes)) body.setAttribute(attribute.name, attribute.value);
  body.setAttribute("data-uf-body", "");
  body.append(...Array.from(parsed.body.childNodes));
  page.append(body);
  sanitise(page);
  scopeElements(page, families);
  resolveStaticHas(page, sheet, shadows);
  const template = document.createElement("template");
  template.content.append(template.content.ownerDocument.importNode(page, true));
  const copy: PreparedPageCopy = { template, sheet, shadows, fonts: [...fonts] };
  holdFonts(copy);
  return copy;
};

const ready = new WeakMap<Promise<PreparedPageCopy>, PreparedPageCopy>();

export const preparedPageCopy = (url: string): PreparedPageCopy | undefined => {
  const known = prepared.get(url);
  return known === undefined ? undefined : ready.get(known);
};

export const preparePageCopy = (url: string, partsUrl: string, when: (run: () => void) => void): Promise<PreparedPageCopy> => {
  const known = prepared.get(url);
  if (known !== undefined) return known;
  const pending = fetchText(url).then(
    (text) =>
      new Promise<PreparedPageCopy>((resolve, reject) =>
        when(() => {
          try {
            resolve(build(text, partsUrl));
          } catch (error) {
            reject(error);
          }
        }),
      ),
  );
  prepared.set(url, pending);
  pending.then(
    (copy) => ready.set(pending, copy),
    () => undefined,
  );
  pending.catch(() => {
    if (prepared.get(url) === pending) prepared.delete(url);
  });
  return pending;
};

const scrollTo = (element: Element, value: string | null): void => {
  if (value === null) return;
  const [top, left] = value.split(",").map(Number);
  element.scrollTo({ top: top || 0, left: left || 0, behavior: "instant" });
};

const attachShadows = (scope: ParentNode, copy: PreparedPageCopy, scrolled: Element[]): void => {
  for (const template of Array.from(scope.querySelectorAll("template[data-uf-shadow]"))) {
    const host = template.parentElement;
    const sheet = copy.shadows[Number(template.getAttribute("data-uf-shadow"))];
    template.remove();
    if (host === null || sheet === undefined || host.shadowRoot !== null) continue;
    let shadow: ShadowRoot;
    try {
      shadow = host.attachShadow({ mode: "open" });
    } catch {
      continue;
    }
    shadow.adoptedStyleSheets = [sheet, stillSheet!];
    shadow.append((template as HTMLTemplateElement).content);
    scrolled.push(...Array.from(shadow.querySelectorAll("[data-uf-scroll]")));
    attachShadows(shadow, copy, scrolled);
  }
};

export const mountPageCopy = (host: HTMLElement, copy: PreparedPageCopy, size: PageCopySize): (() => void) => {
  baseSheet ??= constructed(BASE_CSS);
  stillSheet ??= constructed(STILL_CSS);
  let root = roots.get(host);
  if (root === undefined) {
    root = host.attachShadow({ mode: "closed" });
    roots.set(host, root);
  }
  root.adoptedStyleSheets = [baseSheet, copy.sheet, stillSheet];
  root.replaceChildren(copy.template.content.cloneNode(true));
  const page = root.firstElementChild as HTMLElement | null;
  if (page !== null) {
    page.style.setProperty("width", `${size.w}px`, "important");
    page.style.setProperty("height", `${size.h}px`, "important");
    page.style.setProperty("overflow", "hidden", "important");
    page.style.setProperty("position", "relative", "important");
    page.inert = true;
    const scrolled = Array.from(root.querySelectorAll("[data-uf-scroll]"));
    attachShadows(root, copy, scrolled);
    for (const element of scrolled) scrollTo(element, element.getAttribute("data-uf-scroll"));
  }
  holdFonts(copy);
  const mounted = root;
  let held = true;
  return () => {
    mounted.replaceChildren();
    if (!held) return;
    held = false;
    releaseFonts(copy);
  };
};
