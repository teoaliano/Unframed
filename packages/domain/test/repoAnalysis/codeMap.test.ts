import { describe, expect, it } from "vitest";
import { codeMapOf, findDialogs, findFlags, mergeCodeMap } from "../../src/index.ts";

const tree = (entries: Record<string, string>) => new Map(Object.entries(entries));

describe("dialogs and flags in the code map", () => {
  it("lists the app's own dialogs where they are defined, not the UI kit's primitives", () => {
    const files = tree({
      "src/components/ui/alert-dialog.tsx": "export function AlertDialog() {}",
      "src/features/projects/NewProjectDialog.tsx": "import x from 'y';\n\nexport function NewProjectDialog() {}",
      "src/features/billing.tsx": "const UpgradeModal = () => null;\nexport const ConfirmSheet = () => null;",
      "src/components/SettingsDrawer.vue": "<template></template>",
    });
    expect(findDialogs(files)).toEqual([
      { name: "SettingsDrawer", file: "src/components/SettingsDrawer.vue", line: 1 },
      { name: "UpgradeModal", file: "src/features/billing.tsx", line: 1 },
      { name: "ConfirmSheet", file: "src/features/billing.tsx", line: 2 },
      { name: "NewProjectDialog", file: "src/features/projects/NewProjectDialog.tsx", line: 3 },
    ]);
  });

  it("lists flags read from the environment and from flag helpers, once each, at their first site", () => {
    const files = tree({
      "src/a.ts": ["const beta = import.meta.env.VITE_FEATURE_BETA;", "const url = import.meta.env.VITE_API_URL;", 'if (useFlag("new-editor")) {}'].join("\n"),
      "src/b.ts": ['const x = process.env.NEXT_PUBLIC_ENABLE_CHAT;', 'featureOn("new-editor");', "if (flags.darkMode) {}"].join("\n"),
    });
    expect(findFlags(files)).toEqual([
      { name: "VITE_FEATURE_BETA", file: "src/a.ts", line: 1 },
      { name: "new-editor", file: "src/a.ts", line: 3 },
      { name: "NEXT_PUBLIC_ENABLE_CHAT", file: "src/b.ts", line: 1 },
      { name: "darkMode", file: "src/b.ts", line: 3 },
    ]);
  });
});

describe("merging a fresh code map with the last one", () => {
  it("keeps what an agent added: features, notes, and a route's example, name and group", () => {
    const files = tree({ "package.json": '{"dependencies":{"next":"15"}}', "app/page.tsx": "", "app/projects/[id]/page.tsx": "", "app/new/page.tsx": "" });
    const generated = codeMapOf(files);
    expect(generated).toMatchObject({ version: 1, features: [], notes: "", dialogs: [], flags: [] });
    const edited = {
      ...generated,
      features: [{ name: "Projects", files: ["app/projects/[id]/page.tsx"] }],
      notes: "Signed in through a mock user.",
      routes: generated.routes.map((route) => (route.path === "/projects/:id" ? { ...route, example: "/projects/42", name: "Project", group: "Work" } : route)),
    };
    const merged = mergeCodeMap(edited, codeMapOf(new Map([...files, ["app/settings/page.tsx", ""]])));
    expect(merged.features).toEqual(edited.features);
    expect(merged.notes).toBe("Signed in through a mock user.");
    expect(merged.routes.map((route) => route.path)).toEqual(["/", "/new", "/projects/:id", "/settings"]);
    expect(merged.routes.find((route) => route.path === "/projects/:id")).toMatchObject({ example: "/projects/42", name: "Project", group: "Work" });
    expect(merged.routes.find((route) => route.path === "/settings")).toMatchObject({ name: "Settings", group: "settings" });
    expect(mergeCodeMap(undefined, generated)).toBe(generated);
  });

  it("keeps the routes an agent declared by hand, marked as the agent's, and drops analysed routes the code no longer has", () => {
    const files = tree({ "package.json": '{"dependencies":{"next":"15"}}', "app/page.tsx": "", "app/old/page.tsx": "" });
    const generated = codeMapOf(files);
    const edited = {
      ...generated,
      routes: [
        ...generated.routes,
        { path: "/?view=editor", name: "Editor", group: "editor", example: "/?view=editor" },
        { path: "/settings", file: "src/Settings.tsx", line: 4, source: "agent" },
        { name: "No path" },
      ] as never,
    };
    const merged = mergeCodeMap(edited, codeMapOf(new Map([...files].filter(([path]) => path !== "app/old/page.tsx"))));
    expect(merged.routes.map((route) => [route.path, route.source])).toEqual([
      ["/", "files"],
      ["/?view=editor", "agent"],
      ["/settings", "agent"],
    ]);
    expect(merged.routes[1]).toMatchObject({ name: "Editor", group: "editor", example: "/?view=editor", file: "", line: 1, params: [], layouts: [] });
    expect(merged.routes[2]).toMatchObject({ file: "src/Settings.tsx", line: 4, name: "Settings", group: "settings" });
    expect(mergeCodeMap(merged, codeMapOf(files)).routes.map((route) => [route.path, route.source])).toEqual([
      ["/", "files"],
      ["/?view=editor", "agent"],
      ["/old", "files"],
      ["/settings", "agent"],
    ]);
  });
});

describe("views a query parameter chooses", () => {
  const viteApp = {
    "package.json": '{"dependencies":{"react":"19"},"devDependencies":{"vite":"6"}}',
    "src/main.tsx": 'import { App } from "./App";\nif (new URLSearchParams(window.location.search).get("fps") === "1") meter();\nconst cached = cache.get("mode") === "dark";',
    "src/App.tsx": [
      'import { Nav } from "./Nav";',
      "export function App() {",
      '  const view = new URLSearchParams(location.search).get("view") ?? "home";',
      '  if (view === "settings") return <Settings />;',
      "  switch (view) {",
      '    case "reports":',
      "      return <Reports />;",
      '    case "home":',
      "      return <Home />;",
      "  }",
      "}",
    ].join("\n"),
    "src/Nav.tsx": 'export const Nav = () => <nav><a href="?view=billing-history">Billing</a><a href="?view=${x}">x</a></nav>;',
  };

  it("adds a route for each value the app compares or links a view parameter to, on the route whose code reads it, and leaves out the default and on-off switches", () => {
    const map = codeMapOf(tree(viteApp));
    expect(map.routes.map((route) => [route.path, route.source, route.name, route.group])).toEqual([
      ["/", "files", "Home", "home"],
      ["/?view=billing-history", "query", "Billing History", "home"],
      ["/?view=reports", "query", "Reports", "home"],
      ["/?view=settings", "query", "Settings", "home"],
    ]);
    expect(map.routes.find((route) => route.path === "/?view=settings")).toMatchObject({ file: "src/App.tsx", line: 4, params: [] });
  });

  it("keeps known acronyms upper case in the names of views and routes", () => {
    const map = codeMapOf(
      tree({
        "package.json": '{"dependencies":{"next":"15"}}',
        "app/page.tsx": "export default function Home() { return null; }",
        "app/settings/page.tsx": 'export default function Settings() { const params = useSearchParams(); const tab = params.get("tab"); return tab === "sso" ? <Sso /> : tab === "api-keys" ? <Keys /> : tab === "apiUsage" ? <Usage /> : tab === "idle" ? <Idle /> : null; }',
        "app/faq/page.tsx": "export default function Faq() { return null; }",
      }),
    );
    expect(map.routes.map((route) => [route.path, route.name])).toEqual([
      ["/", "Home"],
      ["/faq", "FAQ"],
      ["/settings", "Settings"],
      ["/settings?tab=api-keys", "API Keys"],
      ["/settings?tab=apiUsage", "API Usage"],
      ["/settings?tab=idle", "Idle"],
      ["/settings?tab=sso", "SSO"],
    ]);
  });

  it("reads Next search params on the page that owns them, and drops the views the code no longer has", () => {
    const files = tree({
      "package.json": '{"dependencies":{"next":"15"}}',
      "app/page.tsx": "export default function Home() { return null; }",
      "app/reports/page.tsx": [
        "export default async function Reports({ searchParams }) {",
        '  if (searchParams.tab === "billing") return <Billing />;',
        "  const { range } = await searchParams;",
        '  return range === "week" ? <Week /> : <Month />;',
        "}",
      ].join("\n"),
      "app/list/page.tsx": 'export default function List() { const params = useSearchParams(); return params.get("sort") === "newest" ? <A /> : <B />; }',
    });
    const map = codeMapOf(files);
    expect(map.routes.filter((route) => route.source === "query").map((route) => [route.path, route.group, route.name])).toEqual([
      ["/list?sort=newest", "list", "Newest"],
      ["/reports?range=week", "reports", "Week"],
      ["/reports?tab=billing", "reports", "Billing"],
    ]);
    const without = mergeCodeMap(map, codeMapOf(new Map([...files, ["app/reports/page.tsx", "export default function Reports() { return null; }"]])));
    expect(without.routes.map((route) => route.path)).toEqual(["/", "/list", "/list?sort=newest", "/reports"]);
  });

  it("reads a router's query but not a data-fetching result that happens to be called query", () => {
    const map = codeMapOf(
      tree({
        "package.json": '{"dependencies":{"next":"15","@tanstack/react-query":"5"}}',
        "pages/index.tsx": [
          "export default function Home() {",
          "  const query = useQuery({ queryKey: [\"todos\"], queryFn });",
          '  if (query.status === "pending") return null;',
          "  const { data, status } = queryResult;",
          '  if (status === "loading") return null;',
          "  const router = useRouter();",
          '  return router.query.tab === "archive" ? <Archive /> : <List />;',
          "}",
        ].join("\n"),
      }),
    );
    expect(map.routes.map((route) => route.path)).toEqual(["/", "/?tab=archive"]);
  });

  it("scans a file of pathological identifiers and unclosed calls quickly", () => {
    const started = performance.now();
    codeMapOf(
      tree({
        "package.json": '{"dependencies":{"react":"19"},"devDependencies":{"vite":"6"}}',
        "src/App.tsx": "query$".repeat(4000),
        "src/b.ts": "new URLSearchParams(" + "a".repeat(64_000),
        "src/c.ts": Array.from({ length: 3000 }, (_, at) => `const v${at} = params.get("p${at}");`).join("\n"),
      }),
    );
    expect(performance.now() - started).toBeLessThan(1500);
  });

  it("scans a file of tens of thousands of comparisons and links in time that grows with the file, not with its square", () => {
    const started = performance.now();
    codeMapOf(
      tree({
        "package.json": '{"dependencies":{"react":"19"},"devDependencies":{"vite":"6"}}',
        "src/App.tsx": ['const v = params.get("v");', ...Array.from({ length: 30_000 }, () => "v === 'a';")].join("\n"),
        "src/links.ts": Array.from({ length: 30_000 }, () => "'/a?v=x';").join("\n"),
      }),
    );
    expect(performance.now() - started).toBeLessThan(1500);
  });

  it("adds the parameter to a view's name only where another route or view already has that name", () => {
    const map = codeMapOf(
      tree({
        "package.json": '{"dependencies":{"next":"15"}}',
        "app/page.tsx": [
          "export default function Home() {",
          "  const searchParams = useSearchParams();",
          '  const view = searchParams.get("view");',
          '  const tab = searchParams.get("tab");',
          '  if (view === "settings") return <Settings />;',
          '  if (view === "archived") return <Archived />;',
          '  if (tab === "archived") return <Archived />;',
          '  if (view === "billing") return <Billing />;',
          "  return null;",
          "}",
        ].join("\n"),
        "app/settings/page.tsx": "export default function Settings() { return null; }",
        "app/reports/page.tsx": 'export default async function Reports({ searchParams }) { const { tab } = await searchParams; return tab === "reports" ? <A /> : <B />; }',
      }),
    );
    expect(map.routes.map((route) => [route.path, route.name])).toEqual([
      ["/", "Home"],
      ["/?tab=archived", "Archived (tab)"],
      ["/?view=archived", "Archived (view)"],
      ["/?view=billing", "Billing"],
      ["/?view=settings", "Settings (view)"],
      ["/reports", "Reports"],
      ["/reports?tab=reports", "Reports (tab)"],
      ["/settings", "Settings"],
    ]);
  });

  it("names a camelCase view word by word and leaves a camelCase page's name as it was", () => {
    const map = codeMapOf(
      tree({
        "package.json": '{"dependencies":{"next":"15"}}',
        "app/page.tsx": 'export default function Home() { const searchParams = useSearchParams(); const view = searchParams.get("view"); return view === "paymentMethods" ? <A /> : <B />; }',
        "app/userSettings/page.tsx": "export default function UserSettings() { return null; }",
      }),
    );
    expect(map.routes.map((route) => [route.path, route.name])).toEqual([
      ["/", "Home"],
      ["/?view=paymentMethods", "Payment Methods"],
      ["/userSettings", "UserSettings"],
    ]);
  });

  it("orders numbered views by their number", () => {
    const map = codeMapOf(
      tree({
        "package.json": '{"dependencies":{"next":"15"}}',
        "app/page.tsx": ["export default function Home() {", "  const searchParams = useSearchParams();", '  const view = searchParams.get("view");', ...["step-43", "step-7", "step-12"].map((step) => `  if (view === "${step}") return <A />;`), "  return null;", "}"].join("\n"),
      }),
    );
    expect(map.routes.map((route) => route.path)).toEqual(["/", "/?view=step-7", "/?view=step-12", "/?view=step-43"]);
  });

  it("names a route an agent declares with a query after the view it picks", () => {
    const merged = mergeCodeMap({ ...codeMapOf(tree(viteApp)), routes: [{ path: "/?panel=agent-rail" }] as never }, codeMapOf(tree(viteApp)));
    expect(merged.routes.find((route) => route.path === "/?panel=agent-rail")).toMatchObject({ source: "agent", name: "Agent Rail", group: "home", params: [] });
  });
});
