import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import type { Locator, Page } from "@playwright/test";
import { makeRepo, repoEngineEnv } from "../../engine/test/gitRepos.ts";
import type { TestEngine } from "../../engine/test/engineProcess.ts";
import { engineChats } from "./agent.ts";
import { openCanvas } from "./canvas.ts";
import { expect, startHostedEngine, startUp } from "./fixtures.ts";

const STARTING = new Set(["creating", "installing", "starting"]);

export const withRepository = async (
  page: Page,
  env: Record<string, string | undefined>,
  use: (engine: TestEngine, project: string, root: string) => Promise<void>,
  prepare?: (root: string) => Promise<void>,
  { whileStarting = false }: { readonly whileStarting?: boolean } = {},
) => {
  const repository = await startUp(async () => {
    const root = await makeRepo("My App");
    await prepare?.(root);
    return { root, engineEnv: await repoEngineEnv({ UNFRAMED_TEST_PICK_FOLDER: root, ...env }) };
  });
  const engine = await startHostedEngine({ env: repository.engineEnv });
  try {
    await startUp(async () => {
      await openCanvas(page, engine, "default");
      await page.getByRole("button", { name: "All projects" }).click();
      await page.getByRole("menuitem", { name: "Add Repository…" }).click();
      await expect(page.locator("[data-canvas-project='my-app'] .tl-canvas")).toBeVisible({ timeout: 30_000 });
      await expect(page.getByRole("menu")).toHaveCount(0);
      if (!whileStarting) await screensStarted(page, engine, "my-app");
    });
    await use(engine, "my-app", repository.root);
  } finally {
    await engine.dispose();
  }
};

export const screenShapes = async (engine: TestEngine, project: string) => {
  const rpc = await engine.rpc();
  try {
    return ((await rpc.call("testCanvas.read", { project })).records as any[]).filter((record) => record.typeName === "shape" && record.type === "screen");
  } finally {
    await rpc.close();
  }
};

export const saveSetup = (engine: TestEngine, project: string, setup: Record<string, unknown>) => {
  const db = new DatabaseSync(join(engine.dataDir, "output", project, "unframed.sqlite"));
  try {
    const full = { setupCommand: "", runCommand: "npm run dev", packageManager: "npm", portMode: { mode: "free" }, files: [], mocks: [], warnings: [], ...setup };
    db.prepare("UPDATE repository SET setup = ? WHERE id = 1").run(JSON.stringify(full));
  } finally {
    db.close();
  }
};

export const firstScreenId = async (engine: TestEngine, project: string) => (await screenShapes(engine, project))[0].id as string;

export const putShapes = async (engine: TestEngine, project: string, put: any[]) => {
  const rpc = await engine.rpc();
  try {
    await rpc.call("testCanvas.apply", { project, change: { put, remove: [] }, origin: { kind: "server", id: "test" } });
  } finally {
    await rpc.close();
  }
};

export const putScreens = async (page: Page, engine: TestEngine, project: string, put: any[]) => {
  await putShapes(engine, project, put);
  for (const shape of put.filter((record) => record.type === "screen")) {
    await expect(page.locator(`[data-shape-id="${shape.id}"] [data-testid=screen]`)).toHaveAttribute("data-route", shape.props.route);
  }
};

export const instancesSettled = async (engine: TestEngine, project: string) => {
  const rpc = await engine.rpc();
  try {
    await expect
      .poll(async () => ((await rpc.call("instances.list", { project })).instances as any[]).filter((instance) => STARTING.has(instance.state)).map((instance) => `${instance.branch}: ${instance.state}`), { timeout: 0 })
      .toEqual([]);
  } finally {
    await rpc.close();
  }
};

export const instancesLive = async (engine: TestEngine, project: string) => {
  const rpc = await engine.rpc();
  try {
    await expect
      .poll(async () => ((await rpc.call("instances.list", { project })).instances as any[]).every((instance) => instance.state === "live" || instance.state === "failed"), { timeout: 0 })
      .toBe(true);
    expect(((await rpc.call("instances.list", { project })).instances as any[]).map((instance) => instance.state)).not.toContain("failed");
  } finally {
    await rpc.close();
  }
};

export const screensReady = (page: Page, project: string) => expect(page.locator(`[data-canvas-project="${project}"] .tl-container[data-screens-ready]`)).toHaveCount(1, { timeout: 0 });

export const screensStarted = async (page: Page, engine: TestEngine, project: string) => {
  await instancesSettled(engine, project);
  await screensReady(page, project);
};

export const reopen = async (page: Page, project: string) => {
  await page.reload();
  await screensReady(page, project);
};

export const setupIdle = (engine: TestEngine, project: string) =>
  expect.poll(async () => (await engineChats(engine, project)).filter((chat) => chat.title === "Setup").map((chat) => chat.status), { timeout: 0 }).not.toContain("running");

export const zoomOn = async (page: Page, screen: Locator, level: RegExp, deltaY: number) => {
  for (let step = 0; step < 80; step++) {
    if (level.test((await screen.getAttribute("data-level")) ?? "")) return;
    const box = await screen.boundingBox();
    if (box !== null) await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await page.keyboard.down("Control");
    await page.mouse.wheel(0, deltaY);
    await page.keyboard.up("Control");
    await page.waitForTimeout(box === null ? 30 : 120);
  }
  await expect(screen).toHaveAttribute("data-level", level);
};

export const EDIT_SCRIPTS = {
  setup: { when: "^Set up this Repository", turns: [{ text: "Looking." }] },
  edit: {
    when: "^Change the heading",
    turns: [{ text: "Changed the heading and added a pricing page.", files: { "src/pages/index.html": "<h1>Changed</h1>\n", "src/pages/pricing.html": "<h1>Pricing</h1>\n" } }],
  },
  mixed: {
    when: "^Add a pricing note",
    turns: [
      {
        text: "Added a pricing note and a pricing page.",
        tools: [{ name: "canvas_write", input: { ops: [{ type: "create", id: "new:note", kind: "prompt", x: 900, y: 0, props: { text: "Pricing: three tiers" } }] } }],
        files: { "src/pages/pricing.html": "<h1>Pricing</h1>\n" },
      },
    ],
  },
};

export const quickZoomIn = async (page: Page, screen: Locator) => {
  const box = (await screen.boundingBox())!;
  return page.evaluate(
    ({ x, y }) =>
      new Promise<{ raised: number | undefined; last: number; stopped: boolean | undefined; levels: string[] }>((resolve) => {
        const canvas = document.querySelector(".tl-canvas")!;
        const blocker = canvas.querySelector(".tl-hit-test-blocker")!;
        const screens = () => [...document.querySelectorAll<HTMLElement>("[data-testid=screen]")];
        let raised: number | undefined;
        let stopped: boolean | undefined;
        const watch = new MutationObserver(() => {
          if (raised !== undefined || !screens().some((each) => each.dataset.level !== "tiny")) return;
          raised = performance.now();
          stopped = blocker.classList.contains("tl-hit-test-blocker__hidden");
        });
        watch.observe(document.body, { subtree: true, attributes: true, attributeFilter: ["data-level"] });
        let sent = 0;
        let last = 0;
        const step = () => {
          canvas.dispatchEvent(new WheelEvent("wheel", { deltaY: -4, ctrlKey: true, clientX: x, clientY: y, bubbles: true, cancelable: true }));
          last = performance.now();
          if (++sent < 30) requestAnimationFrame(step);
          else
            setTimeout(() => {
              watch.disconnect();
              resolve({ raised, last, stopped, levels: screens().map((each) => each.dataset.level ?? "") });
            }, 1000);
        };
        requestAnimationFrame(step);
      }),
    { x: box.x + box.width / 2, y: box.y + box.height / 2 },
  );
};
