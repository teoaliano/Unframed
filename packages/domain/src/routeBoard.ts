import type { CodeRoute } from "./repoAnalysis/types.ts";
import { flowLayout, type FlowLayout } from "./flows.ts";
import { SCREEN_GAP } from "./screens.ts";
import { withoutRestore } from "./mockRuntime.ts";
import { compareRoutePaths, isQueryPath, routeSegments } from "./repoAnalysis/routes.ts";
import { titleCase } from "./repoAnalysis/text.ts";

export const PLACE_MAX_SCREENS = 24;

const OVER_CAP = "more than ";
const ON_CANVAS = "already on the canvas";

export interface RouteToPlace {
  readonly path: string;
  readonly group: string;
  readonly name: string;
}

export interface SkippedRoute {
  readonly path: string;
  readonly reason: string;
}

const groupOf = (path: string): string => routeSegments(path)[0] ?? "home";

const fits = (pattern: string, path: string): boolean => {
  const want = routeSegments(pattern);
  const have = routeSegments(path);
  for (let at = 0; at < want.length; at++) {
    const part = want[at]!;
    if (part.startsWith(":") && part.endsWith("*")) return true;
    if (at >= have.length) return false;
    if (!part.startsWith(":") && part !== have[at]) return false;
  }
  return want.length === have.length;
};

const groupsOf = (routes: ReadonlyArray<RouteToPlace>): Map<string, RouteToPlace[]> => {
  const groups = new Map<string, RouteToPlace[]>();
  for (const route of routes) groups.set(route.group, [...(groups.get(route.group) ?? []), route]);
  return groups;
};

const breadthFirst = (routes: ReadonlyArray<RouteToPlace>, most: number): ReadonlySet<RouteToPlace> => {
  const groups = groupsOf(routes);
  const rank = (route: RouteToPlace): readonly [number, number] => [routeSegments(route.path).length, isQueryPath(route.path) ? 1 : 0];
  const rounds = [...groups.values()].flatMap((group) =>
    [...group]
      .sort((a, b) => {
        const [depthA, queryA] = rank(a);
        const [depthB, queryB] = rank(b);
        return depthA - depthB || queryA - queryB || compareRoutePaths(a.path, b.path);
      })
      .map((route, round) => ({ route, round })),
  );
  return new Set(rounds.sort((a, b) => a.round - b.round).slice(0, most).map((entry) => entry.route));
};

export const placeableRoutes = (
  routes: ReadonlyArray<CodeRoute>,
  options: { readonly asked?: ReadonlyArray<string> | undefined; readonly shown: ReadonlySet<string>; readonly most?: number },
): { readonly place: ReadonlyArray<RouteToPlace>; readonly skipped: ReadonlyArray<SkippedRoute> } => {
  const place: RouteToPlace[] = [];
  const skipped: SkippedRoute[] = [];
  const most = options.most ?? PLACE_MAX_SCREENS;
  const wanted: RouteToPlace[] = [];
  if (options.asked !== undefined) {
    for (const path of options.asked) {
      const route = routes.find((candidate) => candidate.params.length === 0 && candidate.path === path) ?? routes.find((candidate) => fits(candidate.path, path));
      wanted.push({ path, group: route?.group ?? groupOf(path), name: route?.name ?? (titleCase(routeSegments(path).at(-1) ?? "") || "Home") });
    }
  } else
    for (const route of routes) {
      const path = route.params.length === 0 ? route.path : route.example;
      if (path === undefined || path.trim() === "") skipped.push({ path: route.path, reason: "a dynamic route with no example" });
      else wanted.push({ path, group: route.group, name: route.name });
    }
  const candidates: RouteToPlace[] = [];
  for (const route of wanted) {
    if (!route.path.startsWith("/")) skipped.push({ path: route.path, reason: "not a path in the app" });
    else if (routeSegments(route.path).some((part) => part.startsWith(":"))) skipped.push({ path: route.path, reason: "a dynamic route with no example" });
    else if (options.shown.has(withoutRestore(route.path))) skipped.push({ path: route.path, reason: ON_CANVAS });
    else if (!candidates.some((candidate) => candidate.path === route.path)) candidates.push(route);
  }
  const chosen = options.asked === undefined ? breadthFirst(candidates, most) : new Set(candidates.slice(0, most));
  for (const route of candidates) {
    if (chosen.has(route)) place.push(route);
    else skipped.push({ path: route.path, reason: `${OVER_CAP}${most} Screens in one call` });
  }
  return { place, skipped };
};


export interface RouteBoard {
  readonly frames: ReadonlyArray<{ readonly name: string; readonly x: number; readonly y: number; readonly w: number; readonly h: number; readonly screens: ReadonlyArray<{ readonly x: number; readonly y: number; readonly route: RouteToPlace }> }>;
}

const WINDOW_SHAPE = 16 / 10;
const FEW_SCREENS = 4;

const offShape = (box: { readonly w: number; readonly h: number }): number => Math.abs(Math.log(box.w / box.h / WINDOW_SHAPE));

const mostWindowShaped = <T extends { readonly w: number; readonly h: number }>(count: number, arrange: (columns: number) => T): T => {
  let best = arrange(1);
  for (let columns = 2; columns <= count; columns++) {
    const next = arrange(columns);
    if (offShape(next) < offShape(best)) best = next;
  }
  return best;
};

const inRows = (sizes: ReadonlyArray<{ readonly w: number; readonly h: number }>, columns: number) => {
  const spots: Array<{ readonly x: number; readonly y: number }> = [];
  let w = 0;
  let y = 0;
  for (let start = 0; start < sizes.length; start += columns) {
    const row = sizes.slice(start, start + columns);
    let x = 0;
    for (const size of row) {
      spots.push({ x, y });
      x += size.w + 2 * SCREEN_GAP;
    }
    w = Math.max(w, x - 2 * SCREEN_GAP);
    y += Math.max(...row.map((size) => size.h)) + 2 * SCREEN_GAP;
  }
  return { w, h: y - 2 * SCREEN_GAP, spots };
};

const sectionLayout = (w: number, h: number, count: number): FlowLayout => {
  if (count <= FEW_SCREENS) return flowLayout({ x: 0, y: 0, w, h, count });
  const { columns } = mostWindowShaped(count, (columns) => ({ ...flowLayout({ x: 0, y: 0, w, h, count, columns }).group, columns }));
  return flowLayout({ x: 0, y: 0, w, h, count, columns });
};

export const routeBoardLayout = (input: { readonly x: number; readonly y: number; readonly w: number; readonly h: number; readonly routes: ReadonlyArray<RouteToPlace> }): RouteBoard => {
  const sections = [...groupsOf(input.routes).entries()].map(([group, routes]) => ({ group, routes, layout: sectionLayout(input.w, input.h, routes.length) }));
  const rows = mostWindowShaped(sections.length, (columns) => inRows(sections.map((section) => section.layout.group), columns));
  const frames = sections.map(({ group, routes, layout }, at) => ({
    name: titleCase(group) || "Home",
    x: input.x + rows.spots[at]!.x,
    y: input.y + rows.spots[at]!.y,
    w: layout.group.w,
    h: layout.group.h,
    screens: layout.screens.map((at, index) => ({ ...at, route: routes[index]! })),
  }));
  return { frames };
};

const listed = (names: ReadonlyArray<string>): string => (names.length === 1 ? names[0]! : `${names.slice(0, -1).join(", ")} and ${names.at(-1)}`);

const naturally = new Intl.Collator("en", { numeric: true });

export const PLACED_NO_ROUTES = "Placed no Screen: Setup found no page in the code. Ask Setup to place the pages you want to see.";
export const PLACED_NONE_TO_OPEN = "Placed no Screen: no route Setup found has a full path to open, such as /projects/1 for /projects/:id. Ask Setup to place the pages you want to see.";

const nothingPlacedNote = (skipped: ReadonlyArray<SkippedRoute>): string | undefined => {
  if (skipped.length === 0) return PLACED_NO_ROUTES;
  return skipped.some((route) => route.reason === ON_CANVAS) ? undefined : PLACED_NONE_TO_OPEN;
};

export const placementNote = (placed: ReadonlyArray<string>, skipped: ReadonlyArray<SkippedRoute>): string | undefined => {
  if (placed.length === 0) return nothingPlacedNote(skipped);
  const covered = new Set(placed.map(groupOf));
  const missing = [...new Set(skipped.filter((route) => route.reason.startsWith(OVER_CAP)).map((route) => groupOf(route.path)))].filter((group) => !covered.has(group));
  if (missing.length === 0) return undefined;
  const names = missing.map((group) => titleCase(group) || "Home").sort(naturally.compare);
  const sections = (count: number): string => `${count} ${count === 1 ? "section" : "sections"}`;
  const where = covered.size === placed.length ? `, one in each of ${sections(covered.size)}` : ` in ${sections(covered.size)}`;
  const none = missing.length === 1 ? "1 section has none yet" : `${missing.length} sections have none yet`;
  return `Placed ${placed.length} ${placed.length === 1 ? "Screen" : "Screens"}${where}. ${none}: ${listed(names)}. Ask Setup to place ${missing.length === 1 ? "it" : "them"}.`;
};

export const statesFrameName = (route: string): string => `${withoutRestore(route)} states`;
