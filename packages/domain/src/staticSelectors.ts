export type Specificity = readonly [number, number, number];

const HEX = /[0-9A-Fa-f]/;
const IDENT = /[A-Za-z0-9_\-\u0080-￿]/;
const LEGACY_ELEMENTS = /^(before|after|first-line|first-letter)$/i;
const MAX_OF_ARGUMENTS = /^(is|not|has|matches|-webkit-any|-moz-any)$/i;
const NTH_OF = /^(nth-child|nth-last-child)$/i;
const WITH_ARGUMENT = /^(host|host-context)$/i;

const escapeEnd = (text: string, from: number): number => {
  let stop = from + 1;
  if (stop < text.length && HEX.test(text[stop]!)) {
    while (stop < text.length && stop - from <= 6 && HEX.test(text[stop]!)) stop++;
    if (stop < text.length && /\s/.test(text[stop]!)) stop++;
    return stop;
  }
  return Math.min(stop + 1, text.length);
};

const stringEnd = (text: string, from: number): number => {
  const mark = text[from];
  let at = from + 1;
  while (at < text.length && text[at] !== mark) at += text[at] === "\\" ? 2 : 1;
  return Math.min(at + 1, text.length);
};

const identEnd = (text: string, from: number): number => {
  let at = from;
  while (at < text.length) {
    if (text[at] === "\\") at = escapeEnd(text, at);
    else if (IDENT.test(text[at]!)) at++;
    else break;
  }
  return at;
};

const closeEnd = (text: string, open: number): number => {
  const close = text[open] === "(" ? ")" : "]";
  let depth = 0;
  let at = open;
  while (at < text.length) {
    const char = text[at]!;
    if (char === '"' || char === "'") {
      at = stringEnd(text, at);
      continue;
    }
    if (char === "\\") {
      at = escapeEnd(text, at);
      continue;
    }
    if (char === text[open]) depth++;
    else if (char === close && --depth === 0) return at + 1;
    at++;
  }
  return text.length;
};

const skip = (text: string, at: number): number | undefined => {
  const char = text[at]!;
  if (char === '"' || char === "'") return stringEnd(text, at);
  if (char === "\\") return escapeEnd(text, at);
  if (char === "(" || char === "[") return closeEnd(text, at);
  return undefined;
};

export const splitSelectorList = (text: string): string[] => {
  const parts: string[] = [];
  let start = 0;
  let at = 0;
  while (at < text.length) {
    const past = skip(text, at);
    if (past !== undefined) {
      at = past;
      continue;
    }
    if (text[at] === ",") {
      parts.push(text.slice(start, at).trim());
      start = at + 1;
    }
    at++;
  }
  parts.push(text.slice(start).trim());
  return parts.filter((part) => part !== "");
};

export const splitPseudoElement = (selector: string): { readonly origin: string; readonly pseudo: string } => {
  let at = 0;
  while (at < selector.length) {
    const past = skip(selector, at);
    if (past !== undefined) {
      at = past;
      continue;
    }
    if (selector[at] === ":") {
      if (selector[at + 1] === ":") return { origin: selector.slice(0, at), pseudo: selector.slice(at) };
      const stop = identEnd(selector, at + 1);
      if (selector[stop] !== "(" && LEGACY_ELEMENTS.test(selector.slice(at + 1, stop))) return { origin: selector.slice(0, at), pseudo: selector.slice(at) };
      at = stop;
      continue;
    }
    at++;
  }
  return { origin: selector, pseudo: "" };
};

const add = (one: Specificity, other: Specificity): Specificity => [one[0] + other[0], one[1] + other[1], one[2] + other[2]];

const larger = (one: Specificity, other: Specificity): Specificity => {
  for (let index = 0; index < 3; index++) {
    if (one[index]! !== other[index]!) return one[index]! > other[index]! ? one : other;
  }
  return one;
};

const largestOf = (list: string): Specificity => splitSelectorList(list).map(selectorSpecificity).reduce(larger, [0, 0, 0]);

const ofSelectorArgument = (argument: string): string | undefined => {
  let at = 0;
  while (at < argument.length) {
    const past = skip(argument, at);
    if (past !== undefined) {
      at = past;
      continue;
    }
    if (/\s/.test(argument[at - 1] ?? "") && /^of\s/i.test(argument.slice(at))) return argument.slice(at + 2);
    at++;
  }
  return undefined;
};

export function selectorSpecificity(selector: string): Specificity {
  let total: Specificity = [0, 0, 0];
  let at = 0;
  while (at < selector.length) {
    const char = selector[at]!;
    if (char === "#") {
      total = add(total, [1, 0, 0]);
      at = identEnd(selector, at + 1);
      continue;
    }
    if (char === ".") {
      total = add(total, [0, 1, 0]);
      at = identEnd(selector, at + 1);
      continue;
    }
    if (char === "[") {
      total = add(total, [0, 1, 0]);
      at = closeEnd(selector, at);
      continue;
    }
    if (char === ":") {
      const element = selector[at + 1] === ":";
      const start = at + (element ? 2 : 1);
      const stop = identEnd(selector, start);
      const name = selector.slice(start, stop);
      const end = selector[stop] === "(" ? closeEnd(selector, stop) : stop;
      const argument = selector[stop] === "(" ? selector.slice(stop + 1, end - 1) : undefined;
      at = end;
      if (element || LEGACY_ELEMENTS.test(name)) {
        total = add(total, [0, 0, 1]);
        if (argument !== undefined && /^slotted$/i.test(name)) total = add(total, largestOf(argument));
        continue;
      }
      if (/^where$/i.test(name)) continue;
      if (argument !== undefined && MAX_OF_ARGUMENTS.test(name)) {
        total = add(total, largestOf(argument));
        continue;
      }
      total = add(total, [0, 1, 0]);
      if (argument === undefined) continue;
      if (WITH_ARGUMENT.test(name)) total = add(total, largestOf(argument));
      else if (NTH_OF.test(name)) {
        const of = ofSelectorArgument(argument);
        if (of !== undefined) total = add(total, largestOf(of));
      }
      continue;
    }
    if (char === '"' || char === "'") {
      at = stringEnd(selector, at);
      continue;
    }
    if (char === "\\" || IDENT.test(char)) {
      const stop = identEnd(selector, at);
      if (selector[stop] === "|") {
        at = stop + 1;
        continue;
      }
      total = add(total, [0, 0, 1]);
      at = stop;
      continue;
    }
    if (char === "*" && selector[at + 1] === "|") {
      at += 2;
      continue;
    }
    if (char === "|") {
      at++;
      continue;
    }
    at++;
  }
  return total;
}

export const hasPseudoClass = (selector: string): boolean => /:has\(/i.test(selector);

export const resolvedSelector = (attribute: string, token: string, specificity: Specificity): string =>
  `:where([${attribute}~="${token}"])` + ":not(#uf-none)".repeat(specificity[0]) + ":not(.uf-none)".repeat(specificity[1]) + ":not(uf-none)".repeat(specificity[2]);
