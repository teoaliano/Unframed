import type { Page } from "@playwright/test";
import { PROGRESS_SHOW_AFTER_MS } from "@unframed/domain";
import { expect, test } from "./fixtures.ts";
import { clickShape } from "./generation.ts";
import { putShapes, screenShapes, withRepository } from "./screenHarness.ts";

const OPEN_MENU = { state: "the menu open", steps: [{ action: "click", target: { role: "button", name: "Open menu" } }] };

test("an app that boots for seven seconds, busy on the network, still reaches its state", async ({ page }) => {
  await withRepository(page, {}, async (engine, project) => {
    const [first] = await screenShapes(engine, project);
    await putShapes(engine, project, [{ ...first, props: { ...first.props, route: "/boot?ms=7000", w: 640, h: 480, ...OPEN_MENU } }]);
    await clickShape(page, first.id);
    const frame = page.frameLocator(`[data-screen-of="${first.id}"] iframe[data-screen-frame]`);
    await expect(frame.locator("#boot")).toHaveText("Booted", { timeout: 30_000 });
    await expect(frame.getByRole("menuitem", { name: "Settings" })).toBeVisible({ timeout: 10_000 });
    await expect(page.getByTestId("screen-state-failed")).toHaveCount(0);
  });
});

const loadingOf = (page: Page, id: string) => page.locator(`[data-screen-of="${id}"] [data-testid=screen-loading]`);

test("a Screen whose page is still loading its modules says Loading the page… over its picture until the page paints", async ({ page }) => {
  await withRepository(page, {}, async (engine, project) => {
    const [first] = await screenShapes(engine, project);
    await putShapes(engine, project, [{ ...first, props: { ...first.props, route: "/modules?key=slow&ms=3000", w: 640, h: 480 } }]);
    const screen = page.locator("[data-testid=screen]");
    await clickShape(page, first.id);
    await expect(loadingOf(page, first.id)).toHaveText("Loading the page…", { timeout: 10_000 });
    await expect(screen).not.toHaveAttribute("data-painted", "true");
    await expect(screen).toHaveAttribute("data-painted", "true", { timeout: 15_000 });
    await expect(loadingOf(page, first.id)).toHaveCount(0);
  });
});

test("a loading Screen's badge keeps its text at least its own size on screen when the canvas is zoomed out", async ({ page }) => {
  await withRepository(page, {}, async (engine, project) => {
    const [first] = await screenShapes(engine, project);
    const far = { id: "shape:far-group", typeName: "shape", type: "frame", x: first.x + 3600, y: first.y, rotation: 0, index: "a8", parentId: "page:page", isLocked: false, opacity: 1, props: { w: 400, h: 300, name: "far", color: "black" }, meta: {} };
    await putShapes(engine, project, [{ ...first, props: { ...first.props, route: "/modules?key=slow&ms=8000" } }, far]);
    const screen = page.locator(`[data-shape-id="${first.id}"] [data-testid=screen]`);
    await expect(async () => {
      await page.mouse.click(5, 300);
      await page.keyboard.press("Shift+1");
      await expect.poll(async () => (await screen.boundingBox())?.width ?? Infinity, { timeout: 3_000 }).toBeLessThan(first.props.w * 0.4);
    }).toPass({ timeout: 20_000 });
    await clickShape(page, first.id);
    const badge = loadingOf(page, first.id);
    await expect(badge).toHaveText("Loading the page…", { timeout: 10_000 });
    expect((await badge.getByText("Loading the page…").boundingBox())!.height).toBeGreaterThanOrEqual(14);
    const [placed, card] = [(await badge.boundingBox())!, (await screen.boundingBox())!];
    expect(placed.x).toBeGreaterThanOrEqual(card.x);
    expect(placed.x + placed.width).toBeLessThanOrEqual(card.x + card.width + 1);
  });
});

test("a Screen holds back Loading the page… for its first moments, so a page that paints at once never flashes it", async ({ page }) => {
  await withRepository(page, {}, async (engine, project) => {
    const [first] = await screenShapes(engine, project);
    await putShapes(engine, project, [{ ...first, props: { ...first.props, w: 640, h: 480 } }]);
    await page.evaluate((id) => {
      new MutationObserver(() => {
        if ((window as any).__loadingAt === undefined && document.querySelector(`[data-screen-of="${id}"] [data-testid=screen-loading]`) !== null) (window as any).__loadingAt = performance.now();
      }).observe(document.body, { subtree: true, childList: true });
    }, first.id);
    const clickedAt = await page.evaluate(() => performance.now());
    await clickShape(page, first.id);
    await expect(page.locator("[data-testid=screen]")).toHaveAttribute("data-painted", "true", { timeout: 15_000 });
    const loadingAt = await page.evaluate(() => (window as any).__loadingAt as number | undefined);
    if (loadingAt !== undefined) expect(loadingAt - clickedAt).toBeGreaterThanOrEqual(PROGRESS_SHOW_AFTER_MS);
  });
});

test("a Screen keeps its picture and says Reaching the saved state… while its steps replay, and shows the page once they are done", async ({ page }) => {
  await withRepository(page, {}, async (engine, project) => {
    const [first] = await screenShapes(engine, project);
    await putShapes(engine, project, [{ ...first, props: { ...first.props, route: "/boot?ms=4000", w: 640, h: 480, ...OPEN_MENU } }]);
    const screen = page.locator("[data-testid=screen]");
    const frame = page.frameLocator(`[data-screen-of="${first.id}"] iframe[data-screen-frame]`);
    await clickShape(page, first.id);
    await expect(loadingOf(page, first.id)).toHaveText("Reaching the saved state…", { timeout: 15_000 });
    await expect(frame.locator("#boot")).toHaveText("Booting");
    await expect(screen).not.toHaveAttribute("data-painted", "true");
    await expect(frame.getByRole("menuitem", { name: "Settings" })).toBeVisible({ timeout: 15_000 });
    await expect(screen).toHaveAttribute("data-painted", "true");
    await expect(loadingOf(page, first.id)).toHaveCount(0);
  });
});

test("a page that reloads itself while it loads goes back to its picture, saying Loading the page…, until the new page paints", async ({ page }) => {
  await withRepository(page, {}, async (engine, project) => {
    const [first] = await screenShapes(engine, project);
    await putShapes(engine, project, [{ ...first, props: { ...first.props, route: "/modules?key=again&ms=4000&reloads=1", w: 640, h: 480 } }]);
    const screen = page.locator("[data-testid=screen]");
    const frame = page.frameLocator(`[data-screen-of="${first.id}"] iframe[data-screen-frame]`);
    await clickShape(page, first.id);
    await expect(frame.locator("#load")).toHaveText("Load 2", { timeout: 15_000 });
    await expect(screen).not.toHaveAttribute("data-painted", "true");
    await expect(loadingOf(page, first.id)).toHaveText("Loading the page…");
    await expect(screen).toHaveAttribute("data-painted", "true", { timeout: 15_000 });
    await expect(loadingOf(page, first.id)).toHaveCount(0);
    await expect(frame.locator("#load")).toHaveText("Load 2");
  });
});

const hits = async (page: Page, key: string) => {
  const frame = page.frames().find((item) => item.url().includes(`key=${key}`));
  if (frame === undefined) throw new Error(`no frame for ${key}`);
  return frame.evaluate(async (key) => (await fetch(`/__fake/hits?key=${key}`)).json() as Promise<number>, key);
};

test("a state that fails once is tried again from a fresh load, and shows no failure when that works", async ({ page }) => {
  await withRepository(page, {}, async (engine, project) => {
    const [first] = await screenShapes(engine, project);
    await page.evaluate(() => {
      (window as any).__failed = false;
      new MutationObserver(() => {
        if (document.querySelector("[data-testid=screen-state-failed]") !== null) (window as any).__failed = true;
      }).observe(document.body, { subtree: true, childList: true });
    });
    await putShapes(engine, project, [{ ...first, props: { ...first.props, route: "/flaky?key=once&fails=1", w: 640, h: 480, ...OPEN_MENU } }]);
    await clickShape(page, first.id);
    const frame = page.frameLocator(`[data-screen-of="${first.id}"] iframe[data-screen-frame]`);
    await expect(frame.getByRole("menuitem", { name: "Settings" })).toBeVisible({ timeout: 30_000 });
    await expect(frame.locator("#load")).toHaveText("Load 2");
    expect(await page.evaluate(() => (window as any).__failed)).toBe(false);
  });
});

test("a state that keeps failing shows Couldn't reach this state after one retry", async ({ page }) => {
  await withRepository(page, {}, async (engine, project) => {
    const [first] = await screenShapes(engine, project);
    await putShapes(engine, project, [{ ...first, props: { ...first.props, route: "/flaky?key=always&fails=99", w: 640, h: 480, ...OPEN_MENU } }]);
    await clickShape(page, first.id);
    await expect(page.getByTestId("screen-state-failed")).toBeVisible({ timeout: 30_000 });
    const failedAt = await hits(page, "always");
    await page.waitForTimeout(1000);
    expect(await hits(page, "always")).toBe(failedAt);
  });
});

test("with ?fps=1 the meter counts Screens by tier, and replays, retries and failed states", async ({ page }) => {
  await withRepository(page, { UNFRAMED_TEST_RENDERER: "ok" }, async (engine, project) => {
    await page.goto(`${engine.origin}/?fps=1`);
    const screen = page.locator(`[data-canvas-project="${project}"] [data-testid=screen]`);
    await expect(screen).toHaveAttribute("data-picture", /^[a-f0-9]{40}$/, { timeout: 30_000 });
    await expect(screen).toHaveAttribute("data-level", "page");
    await expect(screen.locator("[data-testid=screen-page-copy]")).toHaveAttribute("data-built", "true", { timeout: 10_000 });
    const line = page.locator("[data-fps-screens]");
    await expect(line).toHaveText("screens: live 0 · warming 0 · parked 0 · snapshot 1 · picture 0 · replays 0 · retries 0 · failed 0 · lossy 0");
    const [first] = await screenShapes(engine, project);
    await putShapes(engine, project, [{ ...first, props: { ...first.props, route: "/flaky?key=meter&fails=99", w: 640, h: 480, ...OPEN_MENU } }]);
    await clickShape(page, first.id);
    await expect(page.getByTestId("screen-state-failed")).toBeVisible({ timeout: 30_000 });
    await expect(line).toHaveText("screens: live 1 · warming 0 · parked 0 · snapshot 0 · picture 0 · replays 2 · retries 1 · failed 1 · lossy 0");
    expect(await page.evaluate(() => (window as any).__fps.screens())).toEqual({ live: 1, warming: 0, parked: 0, snapshot: 0, picture: 0, replays: 2, retries: 1, failed: 1, lossy: 0 });
  });
});
