import type { CodeRoute } from "./repoAnalysis/types.ts";
import { flowLayout, type FlowLayout } from "./flows.ts";
import { SCREEN_GAP } from "./screens.ts";
import { withoutRestore } from "./mockRuntime.ts";
import { isQueryPath } from "./repoAnalysis/routes.ts";
import { titleCase } from "./repoAnalysis/text.ts";

export const PLACE_MAX_SCREENS = 24;

export interface RouteToPlace {
  readonly path: string;
  readonly group: string;
  readonly name: string;
}

export interface SkippedRoute {
  readonly path: string;
  readonly reason: string;
}

const segments = (path: string): string[] => path.split(/[?#]/)[0]!.split("/").filter((part) => part !== "");

const groupOf = (path: string): string => segments(path)[0] ?? "home";

const fits = (pattern: string, path: string): boolean => {
  const want = segments(pattern);
  const have = segments(path);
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

const naturally = new Intl.Collator("en", { numeric: true });

const breadthFirst = (routes: ReadonlyArray<RouteToPlace>, most: number): ReadonlySet<RouteToPlace> => {
  const groups = groupsOf(routes);
  const rank = (route: RouteToPlace): readonly [number, number] => [segments(route.path).length, isQueryPath(route.path) ? 1 : 0];
  const rounds = [...groups.values()].flatMap((group) =>
    [...group]
      .sort((a, b) => {
        const [depthA, queryA] = rank(a);
        const [depthB, queryB] = rank(b);
        return depthA - depthB || queryA - queryB || naturally.compare(a.path, b.path);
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
      wanted.push({ path, group: route?.group ?? groupOf(path), name: route?.name ?? (titleCase(segments(path).at(-1) ?? "") || "Home") });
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
    else if (segments(route.path).some((part) => part.startsWith(":"))) skipped.push({ path: route.path, reason: "a dynamic route with no example" });
    else if (options.shown.has(withoutRestore(route.path))) skipped.push({ path: route.path, reason: "already on the canvas" });
    else if (!candidates.some((candidate) => candidate.path === route.path)) candidates.push(route);
  }
  const chosen = options.asked === undefined ? breadthFirst(candidates, most) : new Set(candidates.slice(0, most));
  for (const route of candidates) {
    if (chosen.has(route)) place.push(route);
    else skipped.push({ path: route.path, reason: `more than ${most} Screens in one call` });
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

export const statesFrameName = (route: string): string => `${withoutRestore(route)} states`;
