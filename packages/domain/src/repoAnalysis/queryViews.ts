import type { CodeRoute, SourceFiles } from "./types.ts";
import { importClosure } from "./imports.ts";
import { compareRoutePaths, isQueryPath, routeOf } from "./routes.ts";
import { lineLocator, sortedPaths } from "./text.ts";

const CODE = /\.(?:tsx|jsx|ts|js|mjs|vue|svelte)$/;
const VALUE = /^[A-Za-z][\w-]*$/;
const SWITCHES = new Set(["true", "false", "yes", "no", "on", "off"]);
const SWITCH_REACH = 60;
const MAX_VIEWS = 48;
const MAX_LOCALS = 64;
const QUOTE = "['\"`]";
const NAME = "(?<param>[A-Za-z_$][\\w$-]*)";
const GET = `\\.get\\(\\s*${QUOTE}${NAME}${QUOTE}\\s*\\)`;
const SEARCH_HOLDER = /[Ss]earch|[Qq]uery|[Pp]arams/;
const READS: ReadonlyArray<RegExp> = [
  new RegExp(`\\bURLSearchParams\\([^()]*(?:\\([^()]*\\)[^()]*)?\\)\\s*${GET}`, "g"),
  new RegExp(`(?<![\\w$])(?<holder>[\\w$]+)\\??${GET}`, "g"),
  /(?:(?<![\w$.])searchParams|(?<=\.)query)\??\.(?!get\b|has\b|getAll\b|toString\b|entries\b|keys\b|values\b|forEach\b|then\b)(?<param>[A-Za-z_$][\w$]*)\b(?!\s*\()/g,
];
const DESTRUCTURED = /\{([^{}]+)\}\s*=\s*(?:await\s+)?(?:(?:[\w$]+(?:\(\))?\??\.)+query|(?:[\w$]+\??\.)*searchParams|useSearchParams\(\)|useSearch\([^)]*\))(?![\w$])/g;
const COMPARED = new RegExp(`\\s*\\)?\\s*[!=]==?\\s*${QUOTE}([^'"\`]*)${QUOTE}`, "y");
const DEFAULTED = new RegExp(`\\s*(?:\\?\\?|\\|\\|)\\s*${QUOTE}([^'"\`]*)${QUOTE}`, "y");
const ASSIGNED = /(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*=\s*(?:await\s+|new\s+)?$/;

interface Site {
  readonly param: string;
  readonly value: string;
  readonly file: string;
  readonly line: number;
  readonly base?: string;
}

const escape = (text: string): string => text.replace(/[$]/g, "\\$");

const SWITCH = /\bswitch\s*\(\s*([A-Za-z_$][\w$]*)\s*\)/;
const CASE = new RegExp(`\\bcase\\s+${QUOTE}([^'"\`]*)${QUOTE}`, "g");

const comparedWith = (source: string, lines: ReadonlyArray<string>, lineOf: (index: number) => number, name: string): Array<{ readonly value: string; readonly line: number }> => {
  const word = escape(name);
  const found: Array<{ readonly value: string; readonly line: number }> = [];
  for (const match of source.matchAll(new RegExp(`(?<![\\w$.])${word}\\s*[!=]==?\\s*${QUOTE}([^'"\`]*)${QUOTE}`, "g"))) found.push({ value: match[1]!, line: lineOf(match.index) });
  for (const match of source.matchAll(new RegExp(`${QUOTE}([^'"\`]*)${QUOTE}\\s*[!=]==?\\s*${word}(?![\\w$])`, "g"))) found.push({ value: match[1]!, line: lineOf(match.index) });
  lines.forEach((line, index) => {
    if (SWITCH.exec(line)?.[1] !== name) return;
    let depth = 0;
    for (let at = index; at < Math.min(lines.length, index + SWITCH_REACH); at++) {
      const text = lines[at]!;
      for (const kase of text.matchAll(CASE)) found.push({ value: kase[1]!, line: at + 1 });
      depth += (text.match(/\{/g) ?? []).length - (text.match(/\}/g) ?? []).length;
      if (at > index && depth <= 0) break;
    }
  });
  return found;
};

const stickyAt = (pattern: RegExp, source: string, at: number): RegExpExecArray | null => {
  pattern.lastIndex = at;
  return pattern.exec(source);
};

const sitesIn = (file: string, source: string): { readonly sites: Site[]; readonly read: ReadonlySet<string> } => {
  const sites: Site[] = [];
  const read = new Set<string>();
  const defaults = new Set<string>();
  const lines = source.split("\n");
  const lineOf = lineLocator(source);
  const locals = new Map<string, Array<{ readonly value: string; readonly line: number }>>();
  const comparedOnce = (name: string) => {
    const known = locals.get(name);
    if (known !== undefined) return known;
    const found = locals.size < MAX_LOCALS ? comparedWith(source, lines, lineOf, name) : [];
    locals.set(name, found);
    return found;
  };
  const add = (param: string, value: string, line: number) => sites.push({ param, value, file, line });
  for (const pattern of READS) {
    for (const match of source.matchAll(pattern)) {
      const holder = match.groups?.holder;
      if (holder !== undefined && !SEARCH_HOLDER.test(holder)) continue;
      const param = match.groups!.param!;
      read.add(param);
      const end = match.index + match[0].length;
      const direct = stickyAt(COMPARED, source, end);
      if (direct !== null) add(param, direct[1]!, lineOf(match.index));
      const fallback = stickyAt(DEFAULTED, source, end);
      if (fallback !== null) defaults.add(`${param}=${fallback[1]}`);
      const assigned = ASSIGNED.exec(source.slice(Math.max(0, match.index - 80), match.index));
      if (assigned !== null) for (const compared of comparedOnce(assigned[1]!)) add(param, compared.value, compared.line);
    }
  }
  for (const match of source.matchAll(DESTRUCTURED)) {
    for (const part of match[1]!.split(",")) {
      const [key, alias] = part.split(/[:=]/).map((piece) => piece.trim());
      if (key === undefined || !/^[A-Za-z_$][\w$]*$/.test(key)) continue;
      read.add(key);
      const local = alias !== undefined && /^[A-Za-z_$][\w$]*$/.test(alias) ? alias : key;
      for (const compared of comparedOnce(local)) add(key, compared.value, compared.line);
    }
  }
  return { sites: sites.filter((site) => !defaults.has(`${site.param}=${site.value}`)), read };
};

const linksIn = (file: string, source: string): Site[] => {
  const links: Site[] = [];
  const lineOf = lineLocator(source);
  for (const match of source.matchAll(/(['"`])(\/[\w\-/]*)?\?([^'"`\s]*)\1/g)) {
    const query = match[3]!;
    if (query.includes("${")) continue;
    for (const pair of query.split("&")) {
      const [param, value] = pair.split("=");
      if (param === undefined || value === undefined || !/^[A-Za-z_$][\w$-]*$/.test(param)) continue;
      links.push({ param, value, file, line: lineOf(match.index), ...(match[2] === undefined ? {} : { base: match[2] }) });
    }
  }
  return links;
};

const isView = (value: string): boolean => VALUE.test(value) && !SWITCHES.has(value.toLowerCase());

export const queryViewsOf = (files: SourceFiles, routes: ReadonlyArray<CodeRoute>): CodeRoute[] => {
  const statics = routes.filter((route) => route.params.length === 0 && !isQueryPath(route.path));
  const closures = new Map<string, ReadonlySet<string>>();
  const closureOf = (route: CodeRoute): ReadonlySet<string> => {
    const known = closures.get(route.path);
    if (known !== undefined) return known;
    const set = new Set<string>();
    for (const entry of [route.entry ?? route.file, ...route.layouts]) for (const file of importClosure(files, entry)) set.add(file);
    closures.set(route.path, set);
    return set;
  };
  const ownerOf = (file: string): CodeRoute | undefined => {
    const own = statics.find((route) => (route.entry ?? route.file) === file);
    if (own !== undefined) return own;
    const holding = statics.filter((route) => closureOf(route).has(file)).sort((a, b) => closureOf(a).size - closureOf(b).size || a.path.length - b.path.length || compareRoutePaths(a.path, b.path));
    return holding[0] ?? statics.find((route) => route.path === "/");
  };
  const read = new Set<string>();
  const sites: Site[] = [];
  const links: Site[] = [];
  for (const path of sortedPaths(files)) {
    if (!CODE.test(path)) continue;
    const source = files.get(path)!;
    const found = sitesIn(path, source);
    for (const param of found.read) read.add(param);
    sites.push(...found.sites);
    links.push(...linksIn(path, source));
  }
  const views = new Map<string, CodeRoute>();
  const params = new Map<string, string>();
  for (const site of [...sites, ...links.filter((link) => read.has(link.param))]) {
    if (views.size >= MAX_VIEWS) break;
    if (!isView(site.value)) continue;
    const owner = site.base === undefined ? ownerOf(site.file) : (statics.find((route) => route.path === site.base) ?? ownerOf(site.file));
    const base = site.base ?? owner?.path;
    if (base === undefined) continue;
    const path = `${base}?${site.param}=${site.value}`;
    if (views.has(path)) continue;
    const route = routeOf({ path, file: site.file, line: site.line, source: "query", ...(owner === undefined ? {} : { layouts: owner.layouts, entry: owner.entry ?? owner.file }) });
    views.set(path, { ...route, group: owner?.group ?? route.group });
    params.set(path, site.param);
  }
  const found = [...views.values()];
  const shared = (view: CodeRoute): boolean => routes.some((route) => route.name === view.name) || found.some((other) => other !== view && other.name === view.name);
  return found.map((view) => (shared(view) ? { ...view, name: `${view.name} (${params.get(view.path)})` } : view));
};
