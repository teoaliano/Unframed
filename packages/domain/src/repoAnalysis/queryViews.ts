import type { CodeRoute, SourceFiles } from "./types.ts";
import { importClosure } from "./imports.ts";
import { lineAt, sortedPaths, titleCase } from "./text.ts";

const CODE = /\.(?:tsx|jsx|ts|js|mjs|vue|svelte)$/;
const VALUE = /^[A-Za-z][\w-]*$/;
const SWITCHES = new Set(["true", "false", "yes", "no", "on", "off"]);
const SWITCH_REACH = 60;
const MAX_VIEWS = 48;
const QUOTE = "['\"`]";
const NAME = "([A-Za-z_$][\\w$-]*)";
const READS: ReadonlyArray<RegExp> = [
  new RegExp(`\\bURLSearchParams\\([^()]*(?:\\([^()]*\\))?[^()]*\\)\\s*\\.get\\(\\s*${QUOTE}${NAME}${QUOTE}\\s*\\)`, "g"),
  new RegExp(`\\b[\\w$]*(?:[Ss]earch|[Qq]uery|[Pp]arams)[\\w$]*\\??\\.get\\(\\s*${QUOTE}${NAME}${QUOTE}\\s*\\)`, "g"),
  /\b(?:searchParams|query)\??\.(?!get\b|has\b|getAll\b|toString\b|entries\b|keys\b|values\b|forEach\b|then\b)([A-Za-z_$][\w$]*)\b(?!\s*\()/g,
];
const COMPARED = new RegExp(`^\\s*\\)?\\s*[!=]==?\\s*${QUOTE}([^'"\`]*)${QUOTE}`);
const DEFAULTED = new RegExp(`^\\s*(?:\\?\\?|\\|\\|)\\s*${QUOTE}([^'"\`]*)${QUOTE}`);

interface Site {
  readonly param: string;
  readonly value: string;
  readonly file: string;
  readonly line: number;
  readonly base?: string;
}

const escape = (text: string): string => text.replace(/[$]/g, "\\$");

const comparedWith = (source: string, name: string): Array<{ readonly value: string; readonly line: number }> => {
  const word = escape(name);
  const found: Array<{ readonly value: string; readonly line: number }> = [];
  for (const match of source.matchAll(new RegExp(`(?<![\\w$.])${word}\\s*[!=]==?\\s*${QUOTE}([^'"\`]*)${QUOTE}`, "g"))) found.push({ value: match[1]!, line: lineAt(source, match.index) });
  for (const match of source.matchAll(new RegExp(`${QUOTE}([^'"\`]*)${QUOTE}\\s*[!=]==?\\s*${word}(?![\\w$])`, "g"))) found.push({ value: match[1]!, line: lineAt(source, match.index) });
  const lines = source.split("\n");
  lines.forEach((line, index) => {
    if (!new RegExp(`\\bswitch\\s*\\(\\s*${word}\\s*\\)`).test(line)) return;
    let depth = 0;
    for (let at = index; at < Math.min(lines.length, index + SWITCH_REACH); at++) {
      const text = lines[at]!;
      for (const kase of text.matchAll(new RegExp(`\\bcase\\s+${QUOTE}([^'"\`]*)${QUOTE}`, "g"))) found.push({ value: kase[1]!, line: at + 1 });
      depth += (text.match(/\{/g) ?? []).length - (text.match(/\}/g) ?? []).length;
      if (at > index && depth <= 0) break;
    }
  });
  return found;
};

const sitesIn = (file: string, source: string): { readonly sites: Site[]; readonly read: ReadonlySet<string> } => {
  const sites: Site[] = [];
  const read = new Set<string>();
  const defaults = new Set<string>();
  const add = (param: string, value: string, line: number) => sites.push({ param, value, file, line });
  for (const pattern of READS) {
    for (const match of source.matchAll(pattern)) {
      const param = match[1]!;
      read.add(param);
      const after = source.slice(match.index + match[0].length);
      const direct = COMPARED.exec(after);
      if (direct !== null) add(param, direct[1]!, lineAt(source, match.index));
      const fallback = DEFAULTED.exec(after);
      if (fallback !== null) defaults.add(`${param}=${fallback[1]}`);
      const assigned = /(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*=\s*(?:await\s+|new\s+)?$/.exec(source.slice(Math.max(0, match.index - 80), match.index));
      if (assigned !== null) for (const compared of comparedWith(source, assigned[1]!)) add(param, compared.value, compared.line);
    }
  }
  for (const match of source.matchAll(/\{([^{}]+)\}\s*=\s*(?:await\s+)?(?:[\w$]+\??\.)*(?:searchParams|query|useSearchParams\(\)|useSearch\([^)]*\))/g)) {
    for (const part of match[1]!.split(",")) {
      const [key, alias] = part.split(/[:=]/).map((piece) => piece.trim());
      if (key === undefined || !/^[A-Za-z_$][\w$]*$/.test(key)) continue;
      read.add(key);
      const local = alias !== undefined && /^[A-Za-z_$][\w$]*$/.test(alias) ? alias : key;
      for (const compared of comparedWith(source, local)) add(key, compared.value, compared.line);
    }
  }
  return { sites: sites.filter((site) => !defaults.has(`${site.param}=${site.value}`)), read };
};

const linksIn = (file: string, source: string): Site[] => {
  const links: Site[] = [];
  for (const match of source.matchAll(/(['"`])(\/[\w\-/]*)?\?([^'"`\s]*)\1/g)) {
    const query = match[3]!;
    if (query.includes("${")) continue;
    for (const pair of query.split("&")) {
      const [param, value] = pair.split("=");
      if (param === undefined || value === undefined || !/^[A-Za-z_$][\w$-]*$/.test(param)) continue;
      links.push({ param, value, file, line: lineAt(source, match.index), ...(match[2] === undefined ? {} : { base: match[2] }) });
    }
  }
  return links;
};

const isView = (value: string): boolean => VALUE.test(value) && !SWITCHES.has(value.toLowerCase());

const withQuery = (base: string, param: string, value: string): string => `${base}?${param}=${value}`;

export const queryViewsOf = (files: SourceFiles, routes: ReadonlyArray<CodeRoute>): CodeRoute[] => {
  const statics = routes.filter((route) => route.params.length === 0 && !/[?#]/.test(route.path));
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
    const holding = statics.filter((route) => closureOf(route).has(file)).sort((a, b) => closureOf(a).size - closureOf(b).size || a.path.length - b.path.length || (a.path < b.path ? -1 : 1));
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
  for (const site of [...sites, ...links.filter((link) => read.has(link.param))]) {
    if (views.size >= MAX_VIEWS) break;
    if (!isView(site.value)) continue;
    const owner = site.base === undefined ? ownerOf(site.file) : (statics.find((route) => route.path === site.base) ?? ownerOf(site.file));
    const base = site.base ?? owner?.path;
    if (base === undefined) continue;
    const path = withQuery(base, site.param, site.value);
    if (views.has(path)) continue;
    views.set(path, {
      path,
      file: site.file,
      line: site.line,
      params: [],
      group: owner?.group ?? (base.split("/").filter((part) => part !== "")[0] ?? "home"),
      name: titleCase(site.value),
      source: "query",
      layouts: owner?.layouts ?? [],
      ...(owner === undefined ? {} : { entry: owner.entry ?? owner.file }),
    });
  }
  return [...views.values()];
};
