import type { Page } from "@playwright/test";
import { centre, shapeOnScreen } from "./canvas.ts";
import { expect, test } from "./fixtures.ts";
import { clickShape, settled } from "./generation.ts";
import { putScreens, putShapes, screenShapes, withRepository } from "./screenHarness.ts";
import type { TestEngine } from "../../engine/test/engineProcess.ts";

const editor = (page: Page) => page.getByTestId("artifact-editor");
const centreColumn = (page: Page) => editor(page).locator('[data-editor-column="centre"]');
const panels = (page: Page) => editor(page).locator('[data-editor-column="parameters"]');
const rail = (page: Page) => editor(page).locator('[data-editor-column="rail"]');
const preview = (page: Page) => editor(page).getByTestId("screen-preview");
const SHOWN_FRAME = '[data-screen-of][style*="visibility: visible"] iframe[data-screen-frame]';
const app = (page: Page) => page.frameLocator(SHOWN_FRAME);
const editorTab = (page: Page) => page.locator("[data-slot=top-bar] [role=tab][data-variant='secondary']");

const onRoute = async (page: Page, engine: TestEngine, project: string, route: string) => {
  const [first] = await screenShapes(engine, project);
  await putScreens(page, engine, project, [{ ...first, props: { ...first.props, route } }]);
  return first as { id: string; props: { title: string } };
};

const openFromToolbar = async (page: Page, id: string) => {
  await clickShape(page, id);
  await expect(page.locator("[data-testid=screen]")).toHaveAttribute("data-painted", "true", { timeout: 30_000 });
  await page.getByRole("button", { name: "Editor", exact: true }).click();
  await expect(editor(page)).toBeVisible();
};

test("a Screen opens in the editor from its toolbar and by double-click, live through the proxy, and its tab comes back after a reload", async ({ page }) => {
  await withRepository(page, {}, async (engine, project) => {
    const first = await onRoute(page, engine, project, "/app");
    const title = `${first.props.title} · /app`;
    await openFromToolbar(page, first.id);
    await expect(centreColumn(page).getByTestId("artifact-editor-title")).toHaveText(title);
    await expect(centreColumn(page).getByTestId("artifact-editor-kind")).toHaveText("screen");
    await expect(app(page).getByRole("heading", { name: "Fake app" })).toBeVisible({ timeout: 30_000 });
    await expect(preview(page)).toHaveAttribute("data-painted", "true");
    const box = (await preview(page).boundingBox())!;
    expect(await page.evaluate(({ x, y }) => document.elementFromPoint(x, y)?.tagName, { x: box.x + box.width / 2, y: box.y + box.height / 2 })).toBe("IFRAME");
    await expect(editorTab(page)).toHaveText(title);
    await expect(rail(page).getByRole("heading", { name: "Agent" })).toBeVisible();
    const rpc = await engine.rpc();
    await expect.poll(async () => ((await rpc.call("preferences.get", { keys: ["project.tabs"] })).values["project.tabs"] as { editing?: string } | undefined)?.editing).toBe(`${project}/${first.id}`);
    await rpc.close();

    await page.reload();
    await expect(editor(page)).toBeVisible({ timeout: 20_000 });
    await expect(app(page).getByRole("heading", { name: "Fake app" })).toBeVisible({ timeout: 30_000 });

    await app(page).locator("body").focus();
    await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
    await page.keyboard.press("Escape");
    await expect(editor(page)).toHaveCount(0);
    await expect.poll(() => page.evaluate(() => document.activeElement?.tagName)).not.toBe("IFRAME");
    await page.keyboard.press("Escape");
    const at = await centre(shapeOnScreen(page, first.id));
    const probe = () =>
      page.evaluate(({ x, y, id }) => {
        const hit = document.elementFromPoint(x, y);
        const card = document.querySelector(`[data-shape-id="${id}"] [data-testid=screen]`);
        const host = document.querySelector(`[data-screen-of="${id}"]`) as HTMLElement | null;
        return JSON.stringify({ hit: hit?.tagName, hitScreenOf: hit?.closest("[data-screen-of]")?.getAttribute("data-screen-of") ?? null, hitClass: (hit as HTMLElement | null)?.className?.toString().slice(0, 80), active: document.activeElement?.tagName, interactive: host?.querySelector("iframe")?.getAttribute("data-interactive") ?? null, hostPointer: host?.style.pointerEvents, layerZ: host?.parentElement?.className, painted: card?.getAttribute("data-painted"), selected: (window as any).__selected ?? null });
      }, { x: at.x, y: at.y, id: first.id });
    const before = await probe();
    await page.mouse.dblclick(at.x, at.y);
    await expect(editor(page), `before the double-click: ${before}; after: ${await probe()}`).toBeVisible();
    await expect(centreColumn(page).getByTestId("artifact-editor-title")).toHaveText(title);
  });
});

test("opening a pictured Screen whose dev server is stopped keeps its picture in the editor and marks the start in a corner", async ({ page }) => {
  await withRepository(page, { UNFRAMED_TEST_RENDERER: "ok", FAKE_DEV_LISTEN_DELAY_MS: "3000" }, async (engine, project) => {
    const [first] = await screenShapes(engine, project);
    const id = "shape:editor-pictured";
    await putShapes(engine, project, [
      { ...first, x: -2000, y: -2000 },
      { ...first, id, index: "a5", x: 0, y: 0, props: { ...first.props, route: "/busy?n=0", w: 390, h: 300 } },
    ]);
    await page.mouse.click(5, 300);
    await page.keyboard.press("Shift+1");
    const card = page.locator(`[data-shape-id="${id}"] [data-testid=screen]`);
    await expect(card).toHaveAttribute("data-picture", /^[a-f0-9]{40}$/, { timeout: 60_000 });
    const rpc = await engine.rpc();
    try {
      await rpc.call("instances.stop", { project, id: first.props.instance });
      await expect.poll(async () => (await rpc.call("instances.status", { project, id: first.props.instance })).state, { timeout: 30_000 }).toBe("stopped");
    } finally {
      await rpc.close();
    }
    const at = await centre(shapeOnScreen(page, id));
    await page.mouse.dblclick(at.x, at.y);
    await expect(editor(page)).toBeVisible();
    const overlay = editor(page).getByTestId("artifact-preview").getByTestId("screen-overlay");
    await expect(overlay).toHaveAttribute("data-overlay", "progress", { timeout: 10_000 });
    await expect(overlay).toHaveAttribute("data-compact", "true");
    await expect(overlay).toHaveText("Starting the dev server…");
    expect(await overlay.evaluate((badge) => badge.getBoundingClientRect().height === (badge as HTMLElement).offsetHeight)).toBe(true);
    await expect(preview(page).locator("img[data-testid=screen-snapshot]")).toBeVisible();
    await expect(preview(page)).toHaveAttribute("data-painted", "true", { timeout: 30_000 });
  });
});

test("a Screen's editor header has its chrome and none of a page's own actions, and its preview size is the Screen's viewport", async ({ page }) => {
  await withRepository(page, {}, async (engine, project) => {
    const first = await onRoute(page, engine, project, "/app");
    await openFromToolbar(page, first.id);
    const header = centreColumn(page);
    await expect(header.getByRole("group", { name: "Mode" })).toHaveCount(0);
    await expect(header.getByTestId("screen-branch")).toContainText(first.props.title);
    await expect(header.getByRole("button", { name: "Open in browser" })).toBeVisible();
    await expect(header.getByRole("button", { name: "Open in a new tab" })).toHaveCount(0);
    await expect(header.getByRole("button", { name: /Render/ })).toHaveCount(0);
    await expect(header.getByRole("button", { name: "Component updates available" })).toHaveCount(0);
    await expect(header.getByTestId("preview-size")).toContainText("Desktop 1280");

    await header.getByTestId("screen-branch").click();
    await expect(page.getByRole("menuitem", { name: /Changes/ })).toBeVisible();
    await expect(page.getByRole("menuitem", { name: "Another view of this branch" })).toHaveCount(0);
    await page.keyboard.press("Escape");

    await header.getByTestId("preview-size").click();
    await page.getByRole("radio", { name: "Phone 390" }).click();
    await expect.poll(async () => (await screenShapes(engine, project))[0].props).toMatchObject({ w: 390, h: 844 });
    await expect(header.getByTestId("preview-size")).toContainText("Phone 390");

    const popup = page.waitForEvent("popup");
    await header.getByRole("button", { name: "Open in browser" }).click();
    const opened = await popup;
    expect(opened.url()).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/app$/);
    await expect(opened.getByRole("heading", { name: "Fake app" })).toBeVisible();
    await opened.evaluate(() => {
      const heard: unknown[] = [];
      (window as unknown as { heard: unknown[] }).heard = heard;
      addEventListener("message", (event) => heard.push((event.data as { type?: unknown } | null)?.type ?? event.data));
    });
    for (const key of ["Escape", "v", "i"]) await opened.keyboard.press(key);
    await opened.evaluate(() => new Promise<void>((done) => {
      addEventListener("message", (event) => event.data === "probe" && done());
      postMessage("probe", "*");
    }));
    expect(await opened.evaluate(() => (window as unknown as { heard: unknown[] }).heard)).toEqual(["probe"]);
  });
});

test("every control in a Screen's editor header takes a press anywhere in a 40px square around its centre", async ({ page }) => {
  await withRepository(page, {}, async (engine, project) => {
    const first = await onRoute(page, engine, project, "/app");
    await openFromToolbar(page, first.id);
    const header = centreColumn(page);
    await expect(app(page).getByRole("heading", { name: "Fake app" })).toBeVisible({ timeout: 30_000 });
    await app(page).getByRole("link", { name: "About" }).dispatchEvent("click");
    const controls = [header.getByTestId("screen-branch"), header.getByTestId("preview-size"), header.getByRole("button", { name: "Open in browser" }), header.getByRole("button", { name: "Reset" }), header.getByRole("button", { name: "Keep this page", exact: true })];
    for (const control of controls) {
      await expect(control).toBeEnabled();
      const reached = await control.evaluate((element) => {
        const box = element.getBoundingClientRect();
        const x = box.left + box.width / 2;
        const y = box.top + box.height / 2;
        return [[x, y - 19], [x, y + 19], [x - 19, y], [x + 19, y]].map(([px, py]) => element.contains(document.elementFromPoint(px!, py!)));
      });
      expect([await control.getAttribute("aria-label"), ...reached]).toEqual([await control.getAttribute("aria-label"), true, true, true, true]);
    }
  });
});

test("every icon button in a selected Screen's toolbar takes a press across the toolbar's height and halfway into the gaps beside it, and no two controls share a point", async ({ page }) => {
  await withRepository(page, {}, async (engine, project) => {
    const first = await onRoute(page, engine, project, "/app");
    await clickShape(page, first.id);
    await expect(page.locator("[data-testid=screen]")).toHaveAttribute("data-painted", "true", { timeout: 30_000 });
    await expect(app(page).getByRole("heading", { name: "Fake app" })).toBeVisible({ timeout: 30_000 });
    await app(page).getByRole("link", { name: "About" }).dispatchEvent("click");
    const toolbar = page.getByTestId("selection-toolbar");
    const names = ["Open in browser", "Reset", "Keep this page", "Duplicate", "Record steps", "Record API responses", "Map a Flow", "Show states"];
    for (const name of names) {
      const control = toolbar.getByRole("button", { name, exact: true });
      await expect(control).toBeEnabled();
      const reached = await control.evaluate((element) => {
        let row = element.parentElement!;
        while (getComputedStyle(row).display !== "flex") row = row.parentElement!;
        const bar = element.closest<HTMLElement>("[data-testid=selection-toolbar]")!;
        const edges = bar.getBoundingClientRect();
        const box = element.getBoundingClientRect();
        const x = box.left + box.width / 2;
        const y = box.top + box.height / 2;
        const side = box.width / 2 + parseFloat(getComputedStyle(row).columnGap) / 2 - 1;
        const top = edges.top + bar.clientTop + 1;
        const bottom = edges.top + bar.clientTop + bar.clientHeight - 1;
        return [[x, top], [x, bottom], [x - side, y], [x + side, y]].map(([px, py]) => element.contains(document.elementFromPoint(px!, py!)));
      });
      expect([name, ...reached]).toEqual([name, true, true, true, true]);
    }
    const overlaps = await toolbar.evaluate((bar) => {
      const areas = [...bar.querySelectorAll("button")].map((button) => {
        const area = button.querySelector(":scope > [data-slot=button-hit-area]") ?? button;
        return { name: button.getAttribute("aria-label") ?? button.textContent, box: area.getBoundingClientRect() };
      });
      return areas.flatMap((a, i) =>
        areas.slice(i + 1).filter((b) => Math.min(a.box.right, b.box.right) - Math.max(a.box.left, b.box.left) > 0.5 && Math.min(a.box.bottom, b.box.bottom) - Math.max(a.box.top, b.box.top) > 0.5).map((b) => `${a.name} / ${b.name}`),
      );
    });
    expect(overlaps).toEqual([]);
  });
});

test("navigating in the live app leaves the Screen and its tab title on its saved route until Keep this page in the header saves it; deleting the Screen closes its editor", async ({ page }) => {
  await withRepository(page, {}, async (engine, project) => {
    const first = await onRoute(page, engine, project, "/app");
    await openFromToolbar(page, first.id);
    const keep = centreColumn(page).getByRole("button", { name: "Keep this page", exact: true });
    await expect(app(page).getByRole("heading", { name: "Fake app" })).toBeVisible({ timeout: 30_000 });
    await expect(keep).toBeDisabled();
    await app(page).getByRole("link", { name: "About" }).dispatchEvent("click");
    await expect(app(page).locator("#where")).toHaveText("/app/about");
    await expect(keep).toBeEnabled();
    await page.waitForTimeout(500);
    expect((await screenShapes(engine, project))[0].props.route).toBe("/app");
    await expect(editorTab(page)).toHaveText(`${first.props.title} · /app`);
    await expect(preview(page)).toHaveAttribute("data-route", "/app");

    await keep.click();
    await expect.poll(async () => (await screenShapes(engine, project))[0].props.route).toBe("/app/about");
    await expect(editorTab(page)).toHaveText(`${first.props.title} · /app/about`);
    await expect(preview(page)).toHaveAttribute("data-route", "/app/about");
    await expect(app(page).locator("#where")).toHaveText("/app/about");
    await expect(keep).toBeDisabled();

    const [shape] = await screenShapes(engine, project);
    const rpc = await engine.rpc();
    await rpc.call("testCanvas.apply", { project, change: { put: [], remove: [shape.id] }, origin: { kind: "server", id: "test" } });
    await rpc.close();
    await expect(editor(page)).toHaveCount(0);
    await expect(editorTab(page)).toHaveCount(0);
  });
});

test("a Screen's editor shows Parameters alone: no Design or Layers tabs, no Edit mode, and the live app takes clicks", async ({ page }) => {
  await withRepository(page, {}, async (engine, project) => {
    const first = await onRoute(page, engine, project, "/app");
    await openFromToolbar(page, first.id);
    await expect(app(page).getByRole("heading", { name: "Fake app" })).toBeVisible({ timeout: 30_000 });
    await expect(panels(page).getByRole("heading", { name: "Parameters" })).toBeVisible();
    await expect(panels(page).getByRole("tab")).toHaveCount(0);
    await expect(centreColumn(page).getByRole("group", { name: "Mode" })).toHaveCount(0);
    await app(page).getByRole("button", { name: "Menu" }).dispatchEvent("click");
    await expect(app(page).getByRole("menu")).toBeVisible();

    await app(page).locator("body").evaluate(() =>
      document.addEventListener("keydown", (event) => {
        if (event.key === "Escape") document.getElementById("menu")!.hidden = true;
      }),
    );
    await app(page).getByRole("menuitem", { name: "Settings" }).focus();
    for (const key of ["Escape", "v", "i"]) await page.keyboard.press(key);
    await expect(app(page).getByRole("menu")).toBeHidden();
    await app(page).getByRole("link", { name: "About" }).dispatchEvent("click");
    await expect(centreColumn(page).getByRole("button", { name: "Keep this page", exact: true })).toBeEnabled();
    await expect(editor(page)).toBeVisible();
  });
});

test("a Screen wider than the editor's largest viewport lays its page out at the editor's own size, undistorted", async ({ page }) => {
  await withRepository(page, {}, async (engine, project) => {
    const [first] = await screenShapes(engine, project);
    await putShapes(engine, project, [{ ...first, props: { ...first.props, route: "/app", w: 5000, h: 800 } }]);
    await expect(page.locator(`[data-shape-id="${first.id}"] [data-testid=screen]`)).toHaveCSS("width", "5000px");
    await page.keyboard.press("Shift+1");
    await settled(page.locator(`[data-shape-id="${first.id}"] [data-testid=screen]`));
    await openFromToolbar(page, first.id);
    await expect(preview(page)).toHaveAttribute("data-painted", "true", { timeout: 30_000 });
    const box = (await preview(page).boundingBox())!;
    const frame = page.frames().find((each) => each.url().includes("/app"))!;
    const size = await frame.evaluate(() => ({ w: innerWidth, h: innerHeight }));
    expect(size.w).toBeLessThan(5000);
    expect(Math.abs(size.w / size.h - box.width / box.height)).toBeLessThan(0.02);
  });
});
