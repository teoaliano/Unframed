import { parse, type Options } from "acorn";

type DialLeaf = string | number | boolean;

export interface DialDefaultsSkip {
  readonly path: string;
  readonly reason: string;
}

export type DialDefaultsResult =
  | { readonly ok: true; readonly html: string; readonly written: string[]; readonly skipped: DialDefaultsSkip[] }
  | { readonly ok: false; readonly refusal: string };

type Node = { readonly type: string; readonly start: number; readonly end: number; readonly [key: string]: any };

interface ScriptSpan {
  readonly text: string;
  readonly start: number;
  readonly end: number;
}

interface Splice {
  readonly start: number;
  readonly end: number;
  readonly text: string;
}

class Skip extends Error {}

const SCRIPT = /<script\b([^>]*)>([\s\S]*?)<\/script\s*>/gi;
const COLOUR = /^#([0-9A-Fa-f]{3}|[0-9A-Fa-f]{6}|[0-9A-Fa-f]{8})$/;
const NOT_WRITTEN = "It is not written out in the dials call.";
const EXPRESSION = "It is set by an expression, not a written value.";
const NO_CALL = "The file has no unframed.dials call written out in an inline script.";

const inlineScripts = (html: string): ScriptSpan[] => {
  const spans: ScriptSpan[] = [];
  for (const match of html.matchAll(SCRIPT)) {
    if (/\bsrc\s*=/i.test(match[1]!)) continue;
    const start = match.index! + match[0].indexOf(">") + 1;
    spans.push({ text: match[2]!, start, end: start + match[2]!.length });
  }
  return spans;
};

const parseScript = (text: string): Node | null => {
  for (const sourceType of ["script", "module"] as const) {
    try {
      return parse(text, { ecmaVersion: "latest", sourceType, allowHashBang: true } satisfies Options) as unknown as Node;
    } catch {
    }
  }
  return null;
};

const walk = (node: unknown, visit: (node: Node) => void): void => {
  if (!node || typeof node !== "object") return;
  if (Array.isArray(node)) {
    for (const child of node) walk(child, visit);
    return;
  }
  const current = node as Node;
  if (typeof current.type !== "string") return;
  visit(current);
  for (const key of Object.keys(current)) {
    if (key === "start" || key === "end" || key === "loc") continue;
    const child = current[key];
    if (child && typeof child === "object") walk(child, visit);
  }
};

const isDialsCall = (node: Node): boolean =>
  node.type === "CallExpression" &&
  node.callee.type === "MemberExpression" &&
  !node.callee.computed &&
  node.callee.object.type === "Identifier" &&
  node.callee.object.name === "unframed" &&
  node.callee.property.name === "dials";

const lastDialsCall = (html: string): { span: ScriptSpan; ast: Node; call: Node } | null => {
  let found: { span: ScriptSpan; ast: Node; call: Node } | null = null;
  for (const span of inlineScripts(html)) {
    if (!span.text.includes("dials")) continue;
    const ast = parseScript(span.text);
    if (ast === null) continue;
    walk(ast, (node) => {
      if (isDialsCall(node) && (found === null || found.span !== span || node.start > found.call.start)) found = { span, ast, call: node };
    });
  }
  return found;
};

const configObject = (ast: Node, call: Node): Node | null => {
  const argument: Node | undefined = call.arguments[1];
  if (argument?.type === "ObjectExpression") return argument;
  if (argument?.type !== "Identifier") return null;
  const declarators: Node[] = [];
  const names = new Set<Node>();
  const notReferences = new Set<Node>();
  walk(ast, (node) => {
    if (node.type === "VariableDeclarator" && node.id.type === "Identifier" && node.id.name === argument.name) declarators.push(node);
    if (node.type === "Identifier" && node.name === argument.name) names.add(node);
    if ((node.type === "MemberExpression" || node.type === "MetaProperty") && !node.computed) notReferences.add(node.property);
    if ((node.type === "Property" || node.type === "MethodDefinition" || node.type === "PropertyDefinition") && !node.computed && !node.shorthand) notReferences.add(node.key);
    if (node.type === "LabeledStatement" || node.type === "BreakStatement" || node.type === "ContinueStatement") notReferences.add(node.label);
  });
  const declarator = declarators.length === 1 ? declarators[0]! : undefined;
  if (declarator?.init?.type !== "ObjectExpression") return null;
  for (const name of names) if (name !== declarator.id && name !== argument && !notReferences.has(name)) return null;
  return declarator.init;
};

const keyOf = (property: Node): string | null => {
  if (property.computed) return property.key.type === "Literal" ? String(property.key.value) : null;
  if (property.key.type === "Identifier") return property.key.name;
  if (property.key.type === "Literal") return String(property.key.value);
  return null;
};

const valueAt = (object: Node, key: string): Node => {
  const properties: Node[] = object.properties;
  let index = -1;
  for (let at = properties.length - 1; at >= 0; at--) {
    const property = properties[at]!;
    if (property.type === "Property" && keyOf(property) === key) {
      index = at;
      break;
    }
  }
  if (index < 0) throw new Skip(NOT_WRITTEN);
  if (properties.slice(index + 1).some((property) => property.type === "SpreadElement")) throw new Skip("A spread after it could override it.");
  const property = properties[index]!;
  if (property.kind !== "init" || property.method) throw new Skip(EXPRESSION);
  return property.value;
};

const numberOf = (node: Node | null | undefined): number | null => {
  if (!node) return null;
  if (node.type === "Literal" && typeof node.value === "number") return node.value;
  if (node.type === "UnaryExpression" && (node.operator === "-" || node.operator === "+") && node.argument.type === "Literal" && typeof node.argument.value === "number") {
    return node.operator === "-" ? -node.argument.value : node.argument.value;
  }
  return null;
};

const stringOf = (node: Node | null | undefined): string | null => {
  if (!node) return null;
  if (node.type === "Literal" && typeof node.value === "string") return node.value;
  if (node.type === "TemplateLiteral" && node.expressions.length === 0) return node.quasis[0].value.cooked ?? null;
  return null;
};

const formatNumber = (value: number): string => {
  const tidy = Number(value.toPrecision(12));
  return Object.is(tidy, -0) ? "0" : String(tidy);
};

const quote = (value: string, raw: string): string => {
  const mark = raw.startsWith("'") ? "'" : raw.startsWith("`") ? "`" : '"';
  let body = value.replace(/\\/g, "\\\\");
  body = mark === "`" ? body.replace(/`/g, "\\`").replace(/\$\{/g, "\\${") : body.split(mark).join(`\\${mark}`).replace(/\n/g, "\\n").replace(/\r/g, "\\r");
  body = body.replace(/\u2028/g, "\\u2028").replace(/\u2029/g, "\\u2029").replace(/<\/(script)/gi, "<\\/$1").replace(/<!--/g, "<\\!--");
  return mark + body + mark;
};

const leafSplices = (source: string, node: Node, value: DialLeaf): Splice[] => {
  if (typeof value === "number") {
    if (!Number.isFinite(value)) throw new Skip("It is not a finite number.");
    if (numberOf(node) !== null) return [{ start: node.start, end: node.end, text: formatNumber(value) }];
    if (node.type === "ArrayExpression" && (node.elements.length === 3 || node.elements.length === 4)) {
      if (!node.elements.every((element: Node | null) => numberOf(element) !== null)) throw new Skip(EXPRESSION);
      const first: Node = node.elements[0];
      return [{ start: first.start, end: first.end, text: formatNumber(value) }];
    }
    throw new Skip(numberOf(node) === null && node.type !== "Literal" ? EXPRESSION : "A number does not fit how it is declared.");
  }
  if (typeof value === "boolean") {
    if (node.type === "Literal" && typeof node.value === "boolean") return [{ start: node.start, end: node.end, text: String(value) }];
    throw new Skip(node.type === "Literal" ? "A switch does not fit how it is declared." : EXPRESSION);
  }
  if (node.type === "ArrayExpression") {
    const elements: Array<Node | null> = node.elements;
    const options = elements.map((element) => stringOf(element));
    if (elements.length === 0 || options.some((option) => option === null)) throw new Skip(EXPRESSION);
    const chosen = options.indexOf(value);
    if (chosen < 0) throw new Skip(`"${value}" is not one of its options.`);
    if (chosen === 0) return [];
    const texts = elements.map((element) => source.slice(element!.start, element!.end));
    const order = [texts[chosen]!, ...texts.filter((_, at) => at !== chosen)];
    return elements.map((element, at) => ({ start: element!.start, end: element!.end, text: order[at]! }));
  }
  const current = stringOf(node);
  if (current === null) throw new Skip(node.type === "Literal" ? "Text does not fit how it is declared." : EXPRESSION);
  const wasColour = COLOUR.test(current);
  if (wasColour && !COLOUR.test(value)) throw new Skip("A colour must stay a hex colour.");
  if (!wasColour && COLOUR.test(value)) throw new Skip("This text would turn into a colour picker.");
  return [{ start: node.start, end: node.end, text: quote(value, source.slice(node.start, node.start + 1)) }];
};

const splicesFor = (source: string, config: Node, path: string, value: DialLeaf): Splice[] => {
  const keys = path.split(".");
  let level = config;
  for (const key of keys.slice(0, -1)) {
    const next = valueAt(level, key);
    if (next.type !== "ObjectExpression") throw new Skip(EXPRESSION);
    level = next;
  }
  return leafSplices(source, valueAt(level, keys[keys.length - 1]!), value);
};

const overlaps = (a: readonly Splice[], b: readonly Splice[]): boolean => a.some((x) => b.some((y) => x.start < y.end && y.start < x.end));

export const applyDialDefaults = (html: string, values: Readonly<Record<string, DialLeaf>>): DialDefaultsResult => {
  const found = lastDialsCall(html);
  if (found === null) return { ok: true, html, written: [], skipped: Object.keys(values).map((path) => ({ path, reason: NO_CALL })) };
  const { span, ast, call } = found;
  const config = configObject(ast, call);
  const written: string[] = [];
  const skipped: DialDefaultsSkip[] = [];
  const splices: Splice[] = [];
  for (const path of Object.keys(values)) {
    try {
      if (config === null) throw new Skip(NOT_WRITTEN);
      const these = splicesFor(span.text, config, path, values[path]!);
      if (overlaps(these, splices)) throw new Skip("Another parameter already writes this value.");
      splices.push(...these);
      written.push(path);
    } catch (error) {
      if (!(error instanceof Skip)) throw error;
      skipped.push({ path, reason: error.message });
    }
  }
  let text = span.text;
  for (const splice of [...splices].sort((a, b) => b.start - a.start)) text = text.slice(0, splice.start) + splice.text + text.slice(splice.end);
  if (text !== span.text && parseScript(text) === null) return { ok: false, refusal: "The parameters could not be written into this file." };
  return { ok: true, html: html.slice(0, span.start) + text + html.slice(span.end), written, skipped };
};
