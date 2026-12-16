import { describe, expect, it } from "vitest";
import { mockFileSummary, PLACED_NO_ROUTES, PLACED_NONE_TO_OPEN, placeableRoutes, placementNote, routeBoardLayout, SCREEN_GAP, statesFrameName, type CodeRoute } from "../src/index.ts";

const route = (path: string, extra: Partial<CodeRoute> = {}): CodeRoute => {
  const params = [...path.matchAll(/:([A-Za-z_]+)/g)].map((found) => found[1]!);
  const first = path.split("/").filter((part) => part !== "" && !part.startsWith(":"))[0];
  return { path, file: "src/routes.tsx", line: 1, params, group: first ?? "home", name: first ?? "Home", source: "config", layouts: [], ...extra };
};

describe("routes placed on the canvas", () => {
  it("place every static route and each dynamic route that has an example, and say why the others were skipped", () => {
    const routes = [route("/"), route("/posts"), route("/posts/:id", { example: "/posts/1" }), route("/users/:id"), route("/teams/:team", { example: "/teams/:team" }), route("/settings")];
    const { place, skipped } = placeableRoutes(routes, { shown: new Set(["/settings"]) });
    expect(place.map((entry) => entry.path)).toEqual(["/", "/posts", "/posts/1"]);
    expect(place[2]).toEqual({ path: "/posts/1", group: "posts", name: "posts" });
    expect(skipped).toEqual([
      { path: "/users/:id", reason: "a dynamic route with no example" },
      { path: "/teams/:team", reason: "a dynamic route with no example" },
      { path: "/settings", reason: "already on the canvas" },
    ]);
  });

  it("take asked paths, naming them from the route they fit, and stop at the most one call places", () => {
    const routes = [route("/posts/:id"), route("/files/:path*")];
    const { place, skipped } = placeableRoutes(routes, { asked: ["/posts/7", "/posts/:id", "/files/a/b", "/new-thing", "nope", "/posts/7"], shown: new Set(), most: 3 });
    expect(place).toEqual([
      { path: "/posts/7", group: "posts", name: "posts" },
      { path: "/files/a/b", group: "files", name: "files" },
      { path: "/new-thing", group: "new-thing", name: "New Thing" },
    ]);
    expect(skipped).toEqual([
      { path: "/posts/:id", reason: "a dynamic route with no example" },
      { path: "nope", reason: "not a path in the app" },
    ]);
    expect(placeableRoutes([route("/a"), route("/b")], { shown: new Set(), most: 1 }).skipped).toEqual([{ path: "/b", reason: "more than 1 Screens in one call" }]);
  });

  it("cover every section before a second Screen of any when an app has more routes than one call places", () => {
    const paths = ["/", "/a", "/a/1", "/a/10", "/a/2", "/a/3", "/a?tab=x", "/b", "/b/1", "/b/2", "/c"];
    const routes = paths.map((path) => route(path, { group: path.split(/[/?]/)[1] || "home" }));
    const { place, skipped } = placeableRoutes(routes, { shown: new Set(), most: 6 });
    expect(place.map((entry) => entry.path)).toEqual(["/", "/a", "/a?tab=x", "/b", "/b/1", "/c"]);
    expect(skipped).toEqual(["/a/1", "/a/10", "/a/2", "/a/3", "/b/2"].map((path) => ({ path, reason: "more than 6 Screens in one call" })));
    expect(placeableRoutes(routes, { shown: new Set(), most: 7 }).place.map((entry) => entry.path)).toEqual(["/", "/a", "/a/1", "/a?tab=x", "/b", "/b/1", "/c"]);
  });

  it("lay groups out as labelled frames in rows, as many across as keep the board shaped like a window", () => {
    const board = routeBoardLayout({ x: 100, y: 200, w: 390, h: 844, routes: [
      { path: "/", group: "home", name: "Home" },
      { path: "/posts", group: "posts", name: "Posts" },
      { path: "/posts/1", group: "posts", name: "Posts" },
    ] });
    expect(board.frames.map((frame) => [frame.name, frame.screens.length])).toEqual([["Home", 1], ["Posts", 2]]);
    const [home, posts] = board.frames;
    expect([home!.x, home!.y]).toEqual([100, 200]);
    expect([posts!.x, posts!.y]).toEqual([home!.x + home!.w + 2 * SCREEN_GAP, home!.y]);
    expect(posts!.screens[1]!.x).toBeGreaterThan(posts!.screens[0]!.x);
  });

  it("put 24 one-Screen sections five across, in reading order", () => {
    const routes = Array.from({ length: 24 }, (_, at) => ({ path: `/s${at}`, group: `s${at}`, name: `S${at}` }));
    const { frames } = routeBoardLayout({ x: 0, y: 0, w: 1280, h: 800, routes });
    const [first, second] = frames;
    expect(frames.slice(0, 5).map((frame) => frame.y)).toEqual([0, 0, 0, 0, 0]);
    expect(second!.x).toBe(first!.x + first!.w + 2 * SCREEN_GAP);
    expect([frames[5]!.x, frames[5]!.y]).toEqual([first!.x, first!.y + first!.h + 2 * SCREEN_GAP]);
    expect(frames.at(-1)!.y).toBe(4 * (first!.h + 2 * SCREEN_GAP));
  });

  it("lay a section with many Screens out five across for 24, and keep a small one two across", () => {
    const many = Array.from({ length: 24 }, (_, at) => ({ path: `/?view=v${at}`, group: "home", name: `V${at}` }));
    const [home] = routeBoardLayout({ x: 0, y: 0, w: 1280, h: 800, routes: many }).frames;
    expect(home!.screens.slice(0, 5).map((screen) => screen.y)).toEqual(Array(5).fill(home!.screens[0]!.y));
    expect([home!.screens[5]!.x, home!.screens[5]!.y]).toEqual([home!.screens[0]!.x, home!.screens[0]!.y + 800 + SCREEN_GAP]);
    const few = many.slice(0, 3);
    const [small] = routeBoardLayout({ x: 0, y: 0, w: 1280, h: 800, routes: few }).frames;
    expect(small!.screens.map((screen) => [screen.x, screen.y])).toEqual([
      [small!.screens[0]!.x, small!.screens[0]!.y],
      [small!.screens[0]!.x + 1280 + SCREEN_GAP, small!.screens[0]!.y],
      [small!.screens[0]!.x, small!.screens[0]!.y + 800 + SCREEN_GAP],
    ]);
  });

  it("name a route's states frame after the route without its restore id", () => {
    expect(statesFrameName(`/items?__unframed_restore=s_${"a".repeat(32)}`)).toBe("/items states");
  });
});

describe("the line Looks right adds when sections got no Screen", () => {
  const cap = (path: string) => ({ path, reason: "more than 24 Screens in one call" });

  it("names each section that got no Screen, in order", () => {
    const place = ["/accounts", "/billing", "/calendar"];
    const skipped = [cap("/accounts/list"), cap("/quality-assurance"), cap("/leads/list"), cap("/leads"), cap("/knowledge-base"), { path: "/users/:id", reason: "a dynamic route with no example" }];
    expect(placementNote(place, skipped)).toBe("Placed 3 Screens, one in each of 3 sections. 3 sections have none yet: Knowledge Base, Leads and Quality Assurance. Ask Setup to place them.");
  });

  it("counts sections with several Screens and names a single missing one", () => {
    const place = ["/a", "/a/1", "/b"];
    expect(placementNote(place, [cap("/zones")])).toBe("Placed 3 Screens in 2 sections. 1 section has none yet: Zones. Ask Setup to place it.");
  });

  it("says nothing when every section got a Screen", () => {
    expect(placementNote(["/a"], [cap("/a/1"), { path: "/", reason: "already on the canvas" }])).toBeUndefined();
  });

  it("says why it placed no Screen when no route has a path to open, or the code has no route", () => {
    const dynamic = { path: "/projects/:id", reason: "a dynamic route with no example" };
    expect(placementNote([], [dynamic, { path: "projects/1", reason: "not a path in the app" }])).toBe(PLACED_NONE_TO_OPEN);
    expect(placementNote([], [])).toBe(PLACED_NO_ROUTES);
  });

  it("says nothing when it placed no Screen because the routes already have one", () => {
    expect(placementNote([], [{ path: "/", reason: "already on the canvas" }, { path: "/projects/:id", reason: "a dynamic route with no example" }])).toBeUndefined();
  });
});

describe("a mock file's summary", () => {
  it("lists its handlers, sockets, Collections and Switches from its source", () => {
    const source = [
      "unframed.mock(({ http, ws, data, switches, reply }) => {",
      "  const items = data('items', [{ id: 1 }]);",
      "  const list = switches(\"items\", [\"full\", 'empty', `error`]);",
      "  http.get('/api/items', () => (list === 'empty' ? [] : items.all()));",
      "  http.post(\"/api/items\", ({ body }) => items.insert(body));",
      "  http.any(`*/graphql`, () => reply.pass());",
      "  ws('/live', ({ send }) => send('hi'));",
      "});",
    ].join("\n");
    expect(mockFileSummary("items.mock.js", source)).toEqual({
      file: "items.mock.js",
      handlers: [
        { method: "GET", pattern: "/api/items" },
        { method: "POST", pattern: "/api/items" },
        { method: "ANY", pattern: "*/graphql" },
      ],
      sockets: ["/live"],
      collections: ["items"],
      switches: [{ name: "items", options: ["full", "empty", "error"] }],
    });
  });
});
