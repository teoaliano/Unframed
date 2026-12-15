import type { CodeDialog, CodeFlag, CodeMap, CodeRoute, SourceFiles } from "./types.ts";
import { queryViewsOf } from "./queryViews.ts";
import { discoverRoutes, routeOf } from "./routes.ts";
import { lineLocator, sortedPaths } from "./text.ts";

const CODE = /\.(?:tsx|jsx|ts|js|mjs|vue|svelte)$/;
const DIALOG_NAME = /^[A-Z]\w*(?:Dialog|Modal|Sheet|Drawer)$/;

export const findDialogs = (files: SourceFiles): CodeDialog[] => {
  const dialogs: CodeDialog[] = [];
  const seen = new Set<string>();
  for (const path of sortedPaths(files)) {
    if (!CODE.test(path) || /(?:^|\/)ui\//.test(path)) continue;
    const source = files.get(path)!;
    const lineOf = lineLocator(source);
    const named = /([^/]+)\.(?:vue|svelte)$/.exec(path)?.[1];
    if (named !== undefined && DIALOG_NAME.test(named) && !seen.has(named)) {
      seen.add(named);
      dialogs.push({ name: named, file: path, line: 1 });
    }
    for (const match of source.matchAll(/(?:^|\n)[ \t]*(?:export\s+)?(?:default\s+)?(?:async\s+)?(?:function|const|let|class)\s+([A-Z]\w*(?:Dialog|Modal|Sheet|Drawer))\b/g)) {
      const name = match[1]!;
      if (seen.has(name)) continue;
      seen.add(name);
      dialogs.push({ name, file: path, line: lineOf(match.index + match[0].indexOf(name)) });
    }
  }
  return dialogs;
};

const FLAGGY = /FEATURE|FLAG|ENABLE/i;
const FLAG_PATTERNS: ReadonlyArray<readonly [RegExp, (name: string) => boolean]> = [
  [/import\.meta\.env\.(\w+)/g, (name) => FLAGGY.test(name)],
  [/process\.env\.(\w+)/g, (name) => FLAGGY.test(name)],
  [/\b(?:useFlag|useFeature|useFeatureFlag|useFeatureFlagEnabled|isEnabled|featureOn|isFeatureEnabled)\(\s*['"`]([^'"`]+)['"`]/g, () => true],
  [/\bflags\.(\w+)/g, () => true],
];

export const findFlags = (files: SourceFiles): CodeFlag[] => {
  const flags: CodeFlag[] = [];
  const seen = new Set<string>();
  for (const path of sortedPaths(files)) {
    if (!CODE.test(path)) continue;
    const source = files.get(path)!;
    const lineOf = lineLocator(source);
    const sites: Array<{ readonly name: string; readonly at: number }> = [];
    for (const [pattern, keep] of FLAG_PATTERNS) for (const match of source.matchAll(pattern)) if (keep(match[1]!)) sites.push({ name: match[1]!, at: match.index });
    for (const site of sites.sort((a, b) => a.at - b.at)) {
      if (seen.has(site.name)) continue;
      seen.add(site.name);
      flags.push({ name: site.name, file: path, line: lineOf(site.at) });
    }
  }
  return flags;
};

const DIGITS = /(\d+)/;

const comparePaths = (a: string, b: string): number => {
  const left = a.split(DIGITS);
  const right = b.split(DIGITS);
  for (let at = 0; at < Math.min(left.length, right.length); at++) {
    const mine = left[at]!;
    const theirs = right[at]!;
    if (mine === theirs) continue;
    if (at % 2 === 1 && Number(mine) !== Number(theirs)) return Number(mine) - Number(theirs);
    return mine < theirs ? -1 : 1;
  }
  return left.length - right.length;
};

const byPath = (a: CodeRoute, b: CodeRoute): number => comparePaths(a.path, b.path);

export const codeMapOf = (files: SourceFiles): CodeMap => {
  const { stack, routes } = discoverRoutes(files);
  const views = queryViewsOf(files, routes);
  return { version: 1, stack, routes: [...routes, ...views].sort(byPath), dialogs: findDialogs(files), flags: findFlags(files), features: [], notes: "" };
};

const ANALYSED_SOURCES: ReadonlySet<string> = new Set(["files", "config", "query"]);

const declaredRoute = (route: Partial<CodeRoute>): CodeRoute | undefined => {
  if (typeof route.path !== "string" || !route.path.startsWith("/") || ANALYSED_SOURCES.has(String(route.source))) return undefined;
  const drafted = routeOf({ path: route.path, file: typeof route.file === "string" ? route.file : "", line: typeof route.line === "number" ? route.line : 1, source: "agent" });
  return {
    ...drafted,
    ...(typeof route.name === "string" ? { name: route.name } : {}),
    ...(typeof route.group === "string" ? { group: route.group } : {}),
    ...(Array.isArray(route.layouts) ? { layouts: route.layouts } : {}),
    ...(typeof route.entry === "string" ? { entry: route.entry } : {}),
    ...(typeof route.example === "string" ? { example: route.example } : {}),
  };
};

export const mergeCodeMap = (previous: CodeMap | undefined, next: CodeMap): CodeMap => {
  if (previous === undefined) return next;
  const before = new Map(previous.routes.map((route) => [route.path, route] as const));
  const found = new Set(next.routes.map((route) => route.path));
  const declared = previous.routes.filter((route) => !found.has(route.path)).flatMap((route) => declaredRoute(route) ?? []);
  const merged = next.routes.map((route) => {
    const kept = before.get(route.path);
    if (kept === undefined) return route;
    return {
      ...route,
      ...(kept.example === undefined ? {} : { example: kept.example }),
      ...(kept.name !== route.name ? { name: kept.name } : {}),
      ...(kept.group !== route.group ? { group: kept.group } : {}),
    };
  });
  return {
    ...next,
    features: previous.features,
    notes: previous.notes,
    routes: [...merged, ...declared].sort(byPath),
  };
};
