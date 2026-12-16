import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { Page } from "@playwright/test";
import { fixStateInstruction, mapFlowInstruction } from "@unframed/domain";
import { git } from "../../engine/test/gitRepos.ts";
import { engineChat, engineChats, FIXTURES } from "./agent.ts";
import { expect, test } from "./fixtures.ts";
import { clickShape } from "./generation.ts";
import { putShapes, screenShapes, withRepository } from "./screenHarness.ts";

test("a narrow Screen's label cuts its branch first and keeps its state whole, with the full label on hover", async ({ page }) => {
  await withRepository(page, {}, async (engine, project) => {
    const [first] = await screenShapes(engine, project);
    const state = "the account settings menu open";
    await putShapes(engine, project, [{ ...first, props: { ...first.props, w: 240, h: 160, state, steps: [{ action: "click", target: { role: "button", name: "Menu" } }] } }]);
    const label = page.locator(`[data-shape-id="${first.id}"] [data-shape-label]`);
    const detail = label.locator("[data-label-detail]");
    await expect(detail).toHaveText(`· ${state}`);
    expect(await detail.evaluate((element) => element.scrollWidth <= element.clientWidth)).toBe(true);
    expect(await label.locator("[data-label-text]").evaluate((element) => element.scrollWidth > element.clientWidth)).toBe(true);
    const card = (await page.locator(`[data-shape-id="${first.id}"] [data-testid=screen]`).boundingBox())!;
    await page.mouse.move(card.x + card.width / 2, card.y + card.height / 2);
    await expect(label).toBeVisible();
    const box = (await label.boundingBox())!;
    await page.mouse.move(box.x + 4, box.y + box.height / 2);
    await page.mouse.move(box.x + 8, box.y + box.height / 2);
    await expect(label).toHaveAttribute("title", `${first.props.title} · ${state}`);
  });
});

test("a Screen's label reads as its branch and its route, or its state when it holds one", async ({ page }) => {
  await withRepository(page, {}, async (engine, project) => {
    const screen = page.locator("[data-testid=screen]");
    const label = screen.locator("[data-shape-label]");
    const [first] = await screenShapes(engine, project);
    await expect(label).toHaveText(`${first.props.title} · /`);
    await putShapes(engine, project, [{ ...first, props: { ...first.props, state: "the menu open", steps: [{ action: "click", target: { role: "button", name: "Menu" } }] } }]);
    await expect(label).toHaveText(`${first.props.title} · the menu open`);
    await expect(screen).toHaveAttribute("data-state", "the menu open");
  });
});

const STATE = { state: "the menu open", steps: [{ action: "click", target: { role: "button", name: "Menu" } }], mocks: [{ url: "/api/items", status: 200, headers: {}, body: "[]", delay: 0 }] };

test("the branch chip's menu adds another view of the branch carrying the Screen's state, says which actions make a worktree, and never says Instance", async ({ page }) => {
  await withRepository(page, {}, async (engine, project) => {
    const [first] = await screenShapes(engine, project);
    await putShapes(engine, project, [{ ...first, props: { ...first.props, route: "/menu", w: 390, h: 844, dials: { accent: "#00ff00" }, ...STATE } }]);
    await expect(page.locator("[data-testid=screen]")).toHaveAttribute("data-route", "/menu");
    await clickShape(page, first.id);
    const toolbar = page.getByTestId("selection-toolbar");
    await expect(toolbar.getByTestId("screen-branch")).toHaveText(first.props.title);
    await expect(toolbar.getByTestId("screen-branch")).toHaveAccessibleName(`Branch ${first.props.title}`);
    await expect(toolbar).not.toContainText("Instance");
    await toolbar.getByTestId("screen-branch").click();
    const menu = page.getByRole("menu");
    await expect(menu.getByRole("menuitem")).toHaveText(["Another view of this branch", "New branch and worktree…New worktree", "Open another branch…New worktree", "Changes", "Remove branch and worktree…"]);
    await expect(menu).not.toContainText("Instance");
    await menu.getByRole("menuitem", { name: "Another view of this branch" }).click();
    await expect.poll(async () => (await screenShapes(engine, project)).length).toBe(2);
    const view = (await screenShapes(engine, project)).find((shape) => shape.id !== first.id);
    expect(view).toMatchObject({ x: first.x + 390 + 80, y: first.y, props: { instance: first.props.instance, route: "/menu", w: 390, h: 844, dials: { accent: "#00ff00" }, ...STATE } });
    await page.keyboard.press("Control+z");
    await expect.poll(async () => (await screenShapes(engine, project)).length).toBe(1);
  });
});

test("Remove branch and worktree removes the Screen's worktree and branch, warning first when the branch has work that would be lost", async ({ page }) => {
  await withRepository(page, {}, async (engine, project, root) => {
    const [first] = await screenShapes(engine, project);
    const rpc = await engine.rpc();
    const made = await rpc.call("instances.create", { project, branch: "try/remove" });
    await rpc.call("instances.start", { project, id: made.id });
    await rpc.close();
    await writeFile(join(made.worktree, "draft.txt"), "draft\n");
    await putShapes(engine, project, [{ ...first, props: { ...first.props, instance: made.id, title: made.branch } }]);
    await clickShape(page, first.id);
    await expect(page.getByTestId("screen-branch-changes")).toHaveText("1", { timeout: 15_000 });
    await page.getByTestId("screen-branch").click();
    await page.getByRole("menuitem", { name: "Remove branch and worktree…" }).click();
    const panel = page.getByTestId("screen-branch-panel");
    await expect(panel).toContainText(`Deletes the worktree at ${made.worktree} and the branch try/remove.`);
    await panel.getByRole("button", { name: "Remove", exact: true }).click();
    await expect(panel).toContainText('The worktree of "try/remove" has uncommitted changes. Remove it anyway to lose them.');
    await panel.getByRole("button", { name: "Remove anyway" }).click();
    await expect(panel).toHaveCount(0);
    await expect(page.locator("[data-testid=screen] [data-testid=screen-overlay]")).toHaveText("Worktree removed");
    expect(git(root, "branch", "--list", "try/remove").trim()).toBe("");
  });
});

const frameOf = (page: Page, shapeId?: string) => page.frameLocator(`${shapeId === undefined ? "[data-screen-of]" : `[data-screen-of="${shapeId}"]`} iframe[data-screen-frame]`);

const selectScreen = async (page: Page, shapeId: string) => {
  await clickShape(page, shapeId);
  await expect(page.locator(`[data-screen-of="${shapeId}"] iframe[data-screen-frame]`)).toHaveAttribute("data-interactive", "true");
};

const blurFrame = (page: Page) => page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());

const savedProps = async (engine: Parameters<Parameters<typeof withRepository>[2]>[0], project: string, id: string) => (await screenShapes(engine, project)).find((shape) => shape.id === id).props;

test("navigating inside a live Screen leaves its saved route alone; Keep this page saves the page it is on as one undoable step, offered only once the page has navigated", async ({ page }) => {
  await withRepository(page, {}, async (engine, project) => {
    const [first] = await screenShapes(engine, project);
    await putShapes(engine, project, [{ ...first, props: { ...first.props, route: "/app" } }]);
    const screen = page.locator("[data-testid=screen]");
    const keep = page.getByTestId("selection-toolbar").getByRole("button", { name: "Keep this page", exact: true });
    await selectScreen(page, first.id);
    await expect(screen).toHaveAttribute("data-painted", "true");
    await expect(keep).toBeDisabled();

    await frameOf(page).getByRole("link", { name: "About" }).dispatchEvent("click");
    await expect(frameOf(page).locator("#where")).toHaveText("/app/about");
    await expect(keep).toBeEnabled();
    await page.waitForTimeout(500);
    await expect(screen).toHaveAttribute("data-route", "/app");
    await expect(screen.locator("[data-shape-label]")).toHaveText(`${first.props.title} · /app`);
    expect((await savedProps(engine, project, first.id)).route).toBe("/app");

    await frameOf(page).locator("body").evaluate(() => history.back());
    await expect.poll(() => frameOf(page).locator("body").evaluate(() => location.pathname)).toBe("/app");
    await expect(keep).toBeDisabled();
    await frameOf(page).getByRole("link", { name: "About" }).dispatchEvent("click");
    await expect(keep).toBeEnabled();
    await keep.click();
    await expect(screen).toHaveAttribute("data-route", "/app/about");
    await expect(screen.locator("[data-shape-label]")).toHaveText(`${first.props.title} · /app/about`);
    await expect.poll(async () => (await savedProps(engine, project, first.id)).route).toBe("/app/about");
    await expect(frameOf(page).locator("#where")).toHaveText("/app/about");
    await expect(keep).toBeDisabled();

    await blurFrame(page);
    await page.keyboard.press("Control+z");
    await expect(screen).toHaveAttribute("data-route", "/app");
    await expect(frameOf(page).locator("#where")).toHaveText("/app");
  });
});

test("a Screen moving between server-rendered pages offers Keep this page only while its frame shows a page other than its saved route", async ({ page }) => {
  await withRepository(page, {}, async (engine, project) => {
    const [first] = await screenShapes(engine, project);
    await putShapes(engine, project, [{ ...first, props: { ...first.props, route: "/mpa" } }]);
    const keep = page.getByTestId("selection-toolbar").getByRole("button", { name: "Keep this page", exact: true });
    await selectScreen(page, first.id);
    await expect(frameOf(page).locator("#where")).toHaveText("/mpa");
    await expect(keep).toBeDisabled();

    await frameOf(page).getByRole("link", { name: "Other" }).dispatchEvent("click");
    await expect(frameOf(page).locator("#where")).toHaveText("/mpa/other");
    await expect(keep).toBeEnabled();

    await frameOf(page).getByRole("link", { name: "Home" }).dispatchEvent("click");
    await expect(frameOf(page).locator("#where")).toHaveText("/mpa");
    await expect(keep).toBeDisabled();
    expect((await savedProps(engine, project, first.id)).route).toBe("/mpa");
  });
});

const MENU_EMPTY = { state: "the menu open with no items", steps: [{ action: "click", target: { role: "button", name: "Menu" } }], mocks: [{ url: "/api/items", status: 200, headers: { "content-type": "application/json" }, body: "[]", delay: 0 }] };

test("a Screen holding a state replays its steps with its own mocks on every load; navigating keeps the state until Keep this page moves it to a plain page, undoably", async ({ page }) => {
  await withRepository(page, {}, async (engine, project) => {
    const [first] = await screenShapes(engine, project);
    await putShapes(engine, project, [
      { ...first, props: { ...first.props, route: "/app", w: 640, h: 480, ...MENU_EMPTY } },
      { ...first, id: "shape:plain", y: first.y + 600, props: { ...first.props, route: "/app", w: 640, h: 480 } },
    ]);
    await expect(page.locator("[data-testid=screen]")).toHaveCount(2);
    await page.keyboard.press("Shift+1");
    const stateful = frameOf(page, first.id);
    await selectScreen(page, first.id);
    await expect(stateful.getByRole("menuitem", { name: "Settings" })).toBeVisible({ timeout: 30_000 });
    await expect(stateful.locator("#list-state")).toHaveText("No items yet");
    await selectScreen(page, "shape:plain");
    await expect(frameOf(page, "shape:plain").locator("#list-state")).toHaveText("2 items");
    await expect(frameOf(page, "shape:plain").getByRole("menuitem", { name: "Settings" })).toBeHidden();

    await page.reload();
    await expect(page.locator(`[data-shape-id="${first.id}"] [data-testid=screen]`)).toBeVisible({ timeout: 30_000 });
    await selectScreen(page, first.id);
    await expect(frameOf(page, first.id).getByRole("menuitem", { name: "Settings" })).toBeVisible({ timeout: 30_000 });
    await expect(frameOf(page, first.id).locator("#list-state")).toHaveText("No items yet");

    await selectScreen(page, first.id);
    await frameOf(page, first.id).getByRole("link", { name: "About" }).dispatchEvent("click");
    await expect(frameOf(page, first.id).locator("#where")).toHaveText("/app/about");
    await page.waitForTimeout(500);
    expect(await savedProps(engine, project, first.id)).toMatchObject({ route: "/app", ...MENU_EMPTY });
    await blurFrame(page);
    await page.locator(`[data-shape-id="${first.id}"] [data-shape-label]`).click({ button: "right" });
    await page.getByTestId("context-menu").getByRole("menuitem", { name: "Keep this page" }).click();
    await expect.poll(async () => (await screenShapes(engine, project)).find((shape) => shape.id === first.id).props).toMatchObject({ route: "/app/about" });
    const moved = (await screenShapes(engine, project)).find((shape) => shape.id === first.id);
    expect(moved.props.steps).toBeUndefined();
    expect(moved.props.mocks).toBeUndefined();
    expect(moved.props.state).toBeUndefined();

    await blurFrame(page);
    await page.keyboard.press("Control+z");
    await expect.poll(async () => (await screenShapes(engine, project)).find((shape) => shape.id === first.id).props).toMatchObject({ route: "/app", ...MENU_EMPTY });
    await expect(frameOf(page, first.id).getByRole("menuitem", { name: "Settings" })).toBeVisible({ timeout: 30_000 });
  });
});

test("a selected Screen whose steps moved it to another page replays its state when the page reloads, and keeps its route", async ({ page }) => {
  await withRepository(page, {}, async (engine, project) => {
    const [first] = await screenShapes(engine, project);
    const elsewhere = { ...MENU_EMPTY, state: "the menu open on about", steps: [{ action: "click", target: { role: "link", name: "About" } }, ...MENU_EMPTY.steps] };
    await putShapes(engine, project, [{ ...first, props: { ...first.props, route: "/app", w: 640, h: 480, ...elsewhere } }]);
    const frame = frameOf(page, first.id);
    await selectScreen(page, first.id);
    await expect(frame.getByRole("menuitem", { name: "Settings" })).toBeVisible({ timeout: 30_000 });
    await expect(frame.locator("#where")).toHaveText("/app/about");

    await frame.locator("body").evaluate((body) => {
      body.dataset.beforeReload = "true";
      setTimeout(() => location.reload(), 0);
    });
    await expect(frame.locator("body[data-before-reload]")).toHaveCount(0);
    await expect(frame.getByRole("menuitem", { name: "Settings" })).toBeVisible({ timeout: 30_000 });
    await expect(frame.locator("#list-state")).toHaveText("No items yet");
    await expect(frame.locator("#where")).toHaveText("/app/about");
    expect((await screenShapes(engine, project)).find((shape) => shape.id === first.id).props).toMatchObject({ route: "/app", ...elsewhere });
  });
});

test("a Screen whose steps no longer work says Couldn't reach this state with the failed step, and its button asks the agent to fix them", async ({ page }) => {
  await withRepository(page, { UNFRAMED_TEST_AGENT_SCRIPT: FIXTURES }, async (engine, project) => {
    const [first] = await screenShapes(engine, project);
    const broken = { state: "the menu open", steps: [{ action: "click", target: { role: "button", name: "Menu" } }, { action: "click", target: { role: "button", name: "Missing" } }] };
    await putShapes(engine, project, [{ ...first, props: { ...first.props, route: "/app", ...broken } }]);
    await clickShape(page, first.id);
    const failed = page.locator("[data-screen-of] [data-testid=screen-state-failed]");
    await expect(failed).toContainText("Couldn't reach this state", { timeout: 30_000 });
    await expect(failed.getByTestId("screen-state-failed-step")).toHaveText("Step 2, click button Missing, failed: nothing matched button Missing within 5 seconds of the page going quiet");
    await failed.getByRole("button", { name: "Ask the agent to fix it" }).click();
    await expect(failed.getByTestId("screen-state-asked")).toHaveText("Sent to the agent.");
    const chats = (await engineChats(engine, project)).filter((chat) => chat.title !== "Setup");
    expect(chats).toHaveLength(1);
    expect((await engineChat(engine, chats[0]!.id, project)).messages.find((message) => message.role === "user")?.text).toBe(
      fixStateInstruction({ shape: first.id.replace(/^shape:/, ""), branch: first.props.title, state: "the menu open", route: "/app", steps: broken.steps, mocks: undefined, number: 2, step: "click button Missing", reason: "nothing matched button Missing within 5 seconds of the page going quiet" }),
    );
  });
});

test("a Screen whose saved steps fail the checks shows why instead of its route without them, and offers no fix the agent cannot make from a step", async ({ page }) => {
  await withRepository(page, {}, async (engine, project) => {
    const [first] = await screenShapes(engine, project);
    await putShapes(engine, project, [{ ...first, props: { ...first.props, route: "/app", state: "an empty list", steps: [{ action: "teleport" }], mocks: [{ url: "/api/items", body: [] }] } }]);
    await clickShape(page, first.id);
    const failed = page.locator(`[data-screen-of="${first.id}"] [data-testid=screen-state-failed]`);
    await expect(failed).toContainText("Couldn't reach this state", { timeout: 30_000 });
    await expect(failed.getByTestId("screen-state-failed-step")).toHaveText(/^This Screen's saved state does not hold up, so it is not shown: Step 1: the action is one of /);
    await expect(failed.getByRole("button", { name: "Ask the agent to fix it" })).toHaveCount(0);
    await expect(page.locator(`[data-screen-of="${first.id}"] iframe[data-screen-frame]`)).toHaveCount(0);
  });
});

test("a selected Screen replaying its steps takes no keyboard focus from the page around it; it takes input once its state is reached", async ({ page }) => {
  await withRepository(page, {}, async (engine, project) => {
    const [first] = await screenShapes(engine, project);
    await putShapes(engine, project, [{ ...first, props: { ...first.props, route: "/boot?ms=1500", w: 640, h: 480, state: "the menu open", steps: [{ action: "click", target: { role: "button", name: "Open menu" } }] } }]);
    await clickShape(page, first.id);
    await page.evaluate(() => {
      const input = document.createElement("input");
      input.id = "host-input";
      document.body.append(input);
      input.focus();
    });
    const frame = page.frameLocator(`[data-screen-of="${first.id}"] iframe[data-screen-frame]`);
    await expect(frame.getByRole("menuitem", { name: "Settings" })).toBeVisible({ timeout: 30_000 });
    await expect(page.locator(`[data-screen-of="${first.id}"] iframe[data-screen-frame]`)).toHaveAttribute("data-interactive", "true", { timeout: 10_000 });
    await page.waitForTimeout(300);
    expect(await page.evaluate(() => document.activeElement?.id)).toBe("host-input");
  });
});

test("Duplicate leaves a copy of the Screen at its current page, size and Parameters beside it, without its state", async ({ page }) => {
  await withRepository(page, {}, async (engine, project) => {
    const [first] = await screenShapes(engine, project);
    await putShapes(engine, project, [{ ...first, props: { ...first.props, route: "/app", w: 390, h: 844, dials: { accent: "#00ff00" }, ...MENU_EMPTY } }]);
    await expect(page.locator("[data-testid=screen]")).toHaveAttribute("data-route", "/app");
    await selectScreen(page, first.id);
    await page.getByTestId("selection-toolbar").getByRole("button", { name: "Duplicate", exact: true }).click();
    await expect.poll(async () => (await screenShapes(engine, project)).length).toBe(2);
    const kept = (await screenShapes(engine, project)).find((shape) => shape.id !== first.id);
    expect(kept).toMatchObject({ x: first.x + 390 + 80, y: first.y, props: { instance: first.props.instance, route: "/app", w: 390, h: 844, dials: { accent: "#00ff00" } } });
    expect(kept.props.steps).toBeUndefined();
    expect(kept.props.mocks).toBeUndefined();
    expect(kept.props.state).toBeUndefined();
  });
});

test("Map a Flow on a selected Screen asks for the flow to map: a described flow maps that flow, an empty one maps the whole app, from the Screen's state", async ({ page }) => {
  await withRepository(page, { UNFRAMED_TEST_AGENT_SCRIPT: FIXTURES }, async (engine, project) => {
    const [first] = await screenShapes(engine, project);
    await putShapes(engine, project, [{ ...first, props: { ...first.props, route: "/app", ...MENU_EMPTY } }]);
    await expect(page.locator("[data-testid=screen]")).toHaveAttribute("data-route", "/app");
    await clickShape(page, first.id);
    const toolbar = page.getByTestId("selection-toolbar");
    await expect(toolbar.getByRole("textbox")).toHaveCount(0);
    await expect(toolbar.getByRole("button", { name: "Explode into a Flow" })).toHaveCount(0);
    const rpc = await engine.rpc();
    const instance = await rpc.call("instances.status", { project, id: first.props.instance });
    await rpc.close();
    const input = { shape: first.id.replace(/^shape:/, ""), state: MENU_EMPTY.state, route: "/app", branch: instance.branch, worktree: instance.worktree };
    const asked = async () => {
      const chats = (await engineChats(engine, project)).filter((chat) => chat.title !== "Setup");
      return Promise.all(chats.map(async (chat) => (await engineChat(engine, chat.id, project)).messages.find((message) => message.role === "user")?.text));
    };

    await toolbar.getByRole("button", { name: "Map a Flow" }).click();
    const panel = page.getByRole("dialog", { name: "Map a Flow" });
    const flow = panel.getByRole("textbox", { name: "Flow" });
    await expect(flow).toBeFocused();
    await expect(panel.getByRole("button", { name: "Map the app" })).toBeVisible();
    await flow.fill("opening the menu and picking Settings");
    await expect(panel.getByRole("button", { name: "Map this flow" })).toBeVisible();
    await flow.press("Enter");
    await expect(panel).toHaveCount(0);
    await expect.poll(asked).toEqual([mapFlowInstruction({ ...input, flow: "opening the menu and picking Settings" })]);

    await clickShape(page, first.id);
    await toolbar.getByRole("button", { name: "Map a Flow" }).click();
    await expect(flow).toHaveValue("");
    await panel.getByRole("button", { name: "Map the app" }).click();
    await expect.poll(async () => (await asked()).sort()).toEqual([mapFlowInstruction(input), mapFlowInstruction({ ...input, flow: "opening the menu and picking Settings" })].sort());
  });
});

test("a live Screen's page gets the Screen's own viewport, the size its state was proved and pictured at, inside the card's border", async ({ page }) => {
  await withRepository(page, {}, async (engine, project) => {
    const [first] = await screenShapes(engine, project);
    await putShapes(engine, project, [
      { ...first, props: { ...first.props, route: "/app", w: 1280, h: 800 } },
      { ...first, id: "shape:phone", y: first.y + 1000, props: { ...first.props, route: "/app", w: 390, h: 844 } },
    ]);
    await expect(page.locator("[data-testid=screen]")).toHaveCount(2);
    await page.keyboard.press("Shift+1");
    for (const [id, size] of [[first.id, [1280, 800]], ["shape:phone", [390, 844]]] as const) {
      await selectScreen(page, id);
      await expect.poll(() => frameOf(page, id).locator("body").evaluate(() => [window.innerWidth, window.innerHeight])).toEqual(size);
    }
  });
});

test("Reset throws away what the person did inside a live Screen, a page they navigated to included, and brings back its saved state", async ({ page }) => {
  await withRepository(page, {}, async (engine, project) => {
    const [first] = await screenShapes(engine, project);
    await putShapes(engine, project, [{ ...first, props: { ...first.props, route: "/app", w: 640, h: 480, ...MENU_EMPTY } }]);
    const screen = page.locator("[data-testid=screen]");
    const frame = frameOf(page, first.id);
    const toolbar = page.getByTestId("selection-toolbar");
    await selectScreen(page, first.id);
    await expect(frame.getByRole("menuitem", { name: "Settings" })).toBeVisible({ timeout: 30_000 });
    await frame.locator("#search-box").fill("typed by hand");
    await expect(frame.locator("#echo")).toHaveText("typed by hand");

    await toolbar.getByRole("button", { name: "Reset", exact: true }).click();
    await expect(frame.locator("#echo")).toHaveText("");
    await expect(frame.getByRole("menuitem", { name: "Settings" })).toBeVisible({ timeout: 30_000 });
    await expect(frame.locator("#list-state")).toHaveText("No items yet");

    await expect(page.locator(`[data-screen-of="${first.id}"] iframe[data-screen-frame]`)).toHaveAttribute("data-interactive", "true");
    await frame.getByRole("link", { name: "About" }).dispatchEvent("click");
    await expect(frame.locator("#where")).toHaveText("/app/about");
    await page.waitForTimeout(500);
    await expect(screen).toHaveAttribute("data-route", "/app");
    expect((await screenShapes(engine, project))[0].props).toMatchObject({ route: "/app", ...MENU_EMPTY });

    await blurFrame(page);
    await screen.locator("[data-shape-label]").click({ button: "right" });
    await page.getByTestId("context-menu").getByRole("menuitem", { name: "Reset" }).click();
    await expect(screen).toHaveAttribute("data-route", "/app");
    await expect.poll(async () => (await screenShapes(engine, project))[0].props).toMatchObject({ route: "/app", ...MENU_EMPTY });
    await expect(frame.locator("#where")).toHaveText("/app");
    await expect(frame.getByRole("menuitem", { name: "Settings" })).toBeVisible({ timeout: 30_000 });
    await expect(frame.locator("#list-state")).toHaveText("No items yet");
  });
});

test("deselecting a Screen the person navigated or typed in shows its saved state when it is picked again, and its picture stays the saved state's", async ({ page }) => {
  await withRepository(page, { UNFRAMED_TEST_RENDERER: "ok" }, async (engine, project) => {
    const [first] = await screenShapes(engine, project);
    await putShapes(engine, project, [{ ...first, props: { ...first.props, route: "/app", w: 640, h: 480, ...MENU_EMPTY } }]);
    const screen = page.locator("[data-testid=screen]");
    const frame = frameOf(page, first.id);
    await selectScreen(page, first.id);
    await expect(frame.getByRole("menuitem", { name: "Settings" })).toBeVisible({ timeout: 30_000 });
    let picture: string | undefined;
    await expect
      .poll(async () => {
        const now = (await savedProps(engine, project, first.id)).picture as string | undefined;
        const stable = now !== undefined && now === picture;
        picture = now;
        if (!stable) return false;
        const copy = await page.evaluate((key) => fetch(`/api/pictures/my-app/${key}.html`).then((response) => response.text()), now);
        return copy.includes('<p id="where">/app</p>') && copy.includes('<div id="menu" role="menu">');
      }, { timeout: 30_000, intervals: [1500] })
      .toBe(true);

    await frame.locator("#search-box").fill("typed by hand");
    await expect(frame.locator("#echo")).toHaveText("typed by hand");
    await page.waitForTimeout(2000);
    await page.mouse.click(60, 300);
    await expect(screen).toHaveAttribute("data-tier", /^(picture|snapshot)$/);
    await expect(page.locator(`[data-screen-of="${first.id}"]`)).toHaveCount(0);
    expect((await savedProps(engine, project, first.id)).picture).toBe(picture);
    expect(await page.evaluate((key) => fetch(`/api/pictures/my-app/${key}.html`).then((response) => response.text()), picture)).not.toContain("typed by hand");
    await expect(screen).toHaveAttribute("data-picture", picture!);

    await selectScreen(page, first.id);
    await expect(frame.getByRole("menuitem", { name: "Settings" })).toBeVisible({ timeout: 30_000 });
    await expect(frame.locator("#echo")).toHaveText("");
    await expect(frame.locator("#list-state")).toHaveText("No items yet");

    await frame.getByRole("link", { name: "About" }).dispatchEvent("click");
    await expect(frame.locator("#where")).toHaveText("/app/about");
    await page.waitForTimeout(2000);
    await page.mouse.click(60, 300);
    await expect(screen).toHaveAttribute("data-tier", /^(picture|snapshot)$/);
    expect(await savedProps(engine, project, first.id)).toMatchObject({ route: "/app", picture, ...MENU_EMPTY });

    await selectScreen(page, first.id);
    await expect(frame.getByRole("menuitem", { name: "Settings" })).toBeVisible({ timeout: 30_000 });
    await expect(frame.locator("#where")).toHaveText("/app");

    await page.mouse.click(60, 300);
    await expect(screen).toHaveAttribute("data-tier", "parked");
  });
});

test("Reset returns to the Screen's saved state after the app reloads, and after a redo brings back a kept page", async ({ page }) => {
  await withRepository(page, {}, async (engine, project) => {
    const [first] = await screenShapes(engine, project);
    await putShapes(engine, project, [{ ...first, props: { ...first.props, route: "/app", w: 640, h: 480, ...MENU_EMPTY } }]);
    const frame = frameOf(page, first.id);
    const toolbar = page.getByTestId("selection-toolbar");
    await selectScreen(page, first.id);
    await expect(frame.getByRole("menuitem", { name: "Settings" })).toBeVisible({ timeout: 30_000 });
    await frame.getByRole("link", { name: "About" }).dispatchEvent("click");
    await expect(frame.locator("#where")).toHaveText("/app/about");
    await page.waitForTimeout(500);

    await page.reload();
    await expect(page.locator(`[data-shape-id="${first.id}"] [data-testid=screen]`)).toBeVisible({ timeout: 30_000 });
    await selectScreen(page, first.id);
    await expect(frame.getByRole("menuitem", { name: "Settings" })).toBeVisible({ timeout: 30_000 });
    await expect(frame.locator("#where")).toHaveText("/app");
    await frame.getByRole("link", { name: "About" }).dispatchEvent("click");
    await expect(frame.locator("#where")).toHaveText("/app/about");
    await toolbar.getByRole("button", { name: "Reset", exact: true }).click();
    await expect(frame.locator("#where")).toHaveText("/app");
    await expect(frame.getByRole("menuitem", { name: "Settings" })).toBeVisible({ timeout: 30_000 });
    expect(await savedProps(engine, project, first.id)).toMatchObject({ route: "/app", ...MENU_EMPTY });

    await expect(page.locator(`[data-screen-of="${first.id}"] iframe[data-screen-frame]`)).toHaveAttribute("data-interactive", "true");
    await frame.getByRole("link", { name: "About" }).dispatchEvent("click");
    await toolbar.getByRole("button", { name: "Keep this page", exact: true }).click();
    await expect.poll(async () => (await savedProps(engine, project, first.id)).route).toBe("/app/about");
    await blurFrame(page);
    await page.keyboard.press("Control+z");
    await expect.poll(async () => savedProps(engine, project, first.id)).toMatchObject({ route: "/app", ...MENU_EMPTY });
    await page.keyboard.press("Control+Shift+z");
    await expect.poll(async () => (await savedProps(engine, project, first.id)).route).toBe("/app/about");
    await expect(frame.locator("#where")).toHaveText("/app/about");
    await expect(page.locator(`[data-screen-of="${first.id}"] iframe[data-screen-frame]`)).toHaveAttribute("data-interactive", "true");
    await frame.locator("#search-box").fill("typed by hand");
    await toolbar.getByRole("button", { name: "Reset", exact: true }).click();
    await expect(frame.locator("#echo")).toHaveText("");
    await expect(frame.locator("#where")).toHaveText("/app/about");
    expect((await savedProps(engine, project, first.id)).steps).toBeUndefined();
  });
});

test("Reset keeps a state label changed while the Screen was live, and is not offered on a Screen with no page open right-clicked inside a selection of several", async ({ page }) => {
  await withRepository(page, {}, async (engine, project) => {
    const [first] = await screenShapes(engine, project);
    const second = { ...first, id: "shape:reset-second", index: "a2V", x: first.x + 800, props: { ...first.props, route: "/app", w: 640, h: 480 } };
    await putShapes(engine, project, [{ ...first, props: { ...first.props, route: "/app", w: 640, h: 480, ...MENU_EMPTY } }, second]);
    const screen = page.locator(`[data-shape-id="${first.id}"] [data-testid=screen]`);
    const frame = frameOf(page, first.id);
    await selectScreen(page, first.id);
    await expect(frame.getByRole("menuitem", { name: "Settings" })).toBeVisible({ timeout: 30_000 });

    const [live] = await screenShapes(engine, project);
    await putShapes(engine, project, [{ ...live, props: { ...live.props, state: "the menu open, renamed" } }]);
    await expect(screen).toHaveAttribute("data-state", "the menu open, renamed");
    await page.getByTestId("selection-toolbar").getByRole("button", { name: "Reset", exact: true }).click();
    await expect(frame.getByRole("menuitem", { name: "Settings" })).toBeVisible({ timeout: 30_000 });
    await page.waitForTimeout(500);
    await expect(screen).toHaveAttribute("data-state", "the menu open, renamed");
    expect((await screenShapes(engine, project)).find((shape) => shape.id === first.id)!.props.state).toBe("the menu open, renamed");

    await blurFrame(page);
    await page.keyboard.press("Escape");
    await page.keyboard.press("Escape");
    await clickShape(page, first.id);
    await clickShape(page, second.id, ["Shift"]);
    await page.locator(`[data-shape-id="${second.id}"] [data-shape-label]`).click({ button: "right" });
    await expect(page.getByTestId("context-menu")).toBeVisible();
    await expect(page.getByTestId("context-menu").getByRole("menuitem", { name: "Reset" })).toHaveCount(0);
  });
});

test("a live Screen loads lazy images near its viewport as the page on its own would, so steps waiting on one reach the state", async ({ page }) => {
  await withRepository(page, {}, async (engine, project) => {
    const [first] = await screenShapes(engine, project);
    const lazy = { state: "the sheet open", steps: [{ action: "click", target: { role: "button", name: "Open sheet" } }, { action: "wait", target: { selector: "#sheet.on" } }] };
    await putShapes(engine, project, [{ ...first, props: { ...first.props, route: "/lazy-sheet", w: 640, h: 480, ...lazy } }]);
    await clickShape(page, first.id);
    await expect(frameOf(page, first.id).locator("#sheet.on")).toHaveCount(1, { timeout: 30_000 });
    await expect(page.locator(`[data-screen-of="${first.id}"] iframe[data-screen-frame]`)).toHaveAttribute("data-interactive", "true");
    await expect(page.locator(`[data-screen-of="${first.id}"] [data-testid=screen-state-failed]`)).toHaveCount(0);
  });
});

test("Record steps keeps what the person clicks and types in a Screen, and Save puts it on a new Screen beside it that replays the steps; Discard keeps nothing", async ({ page }) => {
  await withRepository(page, {}, async (engine, project) => {
    const [first] = await screenShapes(engine, project);
    await putShapes(engine, project, [{ ...first, props: { ...first.props, route: "/app", w: 640, h: 480 } }]);
    const frame = frameOf(page, first.id);
    const toolbar = page.getByTestId("selection-toolbar");
    const iframe = page.locator(`[data-screen-of="${first.id}"] iframe[data-screen-frame]`);
    await selectScreen(page, first.id);
    await frame.locator("#search-box").fill("before recording");

    await toolbar.getByRole("button", { name: "Record steps" }).click();
    const recording = toolbar.getByTestId("screen-recording");
    await expect(recording).toHaveText("0 of 50 steps");
    await expect(frame.locator("#echo")).toHaveText("");
    await expect(iframe).toHaveAttribute("data-interactive", "true");
    await frame.getByRole("button", { name: "Menu" }).press("Enter");
    await expect(recording).toHaveText("1 of 50 steps");
    await frame.getByRole("textbox", { name: "Search" }).fill("pears");
    await frame.getByRole("textbox", { name: "Search" }).press("Enter");
    await expect(recording).toHaveText("3 of 50 steps");

    await recording.click();
    const save = page.getByRole("button", { name: "Save as a new Screen" });
    await expect(save).toBeDisabled();
    await page.getByRole("textbox", { name: "State" }).fill("the menu open while searching");
    await save.click();
    await expect.poll(async () => (await screenShapes(engine, project)).length).toBe(2);
    const made = (await screenShapes(engine, project)).find((shape) => shape.id !== first.id);
    expect(made.props).toMatchObject({
      instance: first.props.instance,
      route: "/app",
      state: "the menu open while searching",
      steps: [
        { action: "click", target: { role: "button", name: "Menu" } },
        { action: "type", target: { role: "textbox", name: "Search" }, text: "pears" },
        { action: "press", key: "Enter", target: { role: "textbox", name: "Search" } },
      ],
    });
    expect((await screenShapes(engine, project)).find((shape) => shape.id === first.id).props.steps).toBeUndefined();
    const replayed = frameOf(page, made.id);
    await expect(replayed.getByRole("menuitem", { name: "Settings" })).toBeVisible({ timeout: 30_000 });
    await expect(replayed.locator("#echo")).toHaveText("pears");
    await expect(toolbar.getByRole("button", { name: "Record steps" })).toBeVisible();

    await blurFrame(page);
    await page.keyboard.press("Escape");
    await selectScreen(page, first.id);
    await toolbar.getByRole("button", { name: "Record steps" }).click();
    await expect(toolbar.getByTestId("screen-recording")).toHaveText("0 of 50 steps");
    await frame.getByRole("button", { name: "Menu" }).press("Enter");
    await expect(toolbar.getByTestId("screen-recording")).toHaveText("1 of 50 steps");
    await toolbar.getByTestId("screen-recording").click();
    await page.getByRole("button", { name: "Discard" }).click();
    await expect(toolbar.getByRole("button", { name: "Record steps" })).toBeVisible();
    await expect(frame.getByRole("menuitem", { name: "Settings" })).toBeHidden();
    expect(await screenShapes(engine, project)).toHaveLength(2);
  });
});

test("Record steps says it is starting until the Screen's reloaded page listens, and counts only from then", async ({ page }) => {
  await withRepository(page, {}, async (engine, project) => {
    const [first] = await screenShapes(engine, project);
    await putShapes(engine, project, [{ ...first, props: { ...first.props, route: "/slow?ms=1500", w: 640, h: 480 } }]);
    const toolbar = page.getByTestId("selection-toolbar");
    await selectScreen(page, first.id);
    await toolbar.getByRole("button", { name: "Record steps" }).click();
    const recording = toolbar.getByTestId("screen-recording");
    await expect(recording).toHaveText("Starting…");
    await expect(recording).toHaveAttribute("data-listening", "false");
    await expect(recording).toHaveText("0 of 50 steps", { timeout: 30_000 });
    await expect(recording).toHaveAttribute("data-listening", "true");
  });
});

test("Record steps counts nothing from the page that was showing when it started, even when that page reports a paint before the reload", async ({ page }) => {
  let holding = false;
  const held: Array<() => void> = [];
  await page.routeWebSocket("**/ws", (socket) => {
    const server = socket.connectToServer();
    socket.onMessage((message) => {
      const frame = JSON.parse(String(message));
      if (holding && frame._tag === "Request" && frame.tag === "screens.stateToken") held.push(() => server.send(message));
      else server.send(message);
    });
    server.onMessage((message) => socket.send(message));
  });
  await withRepository(page, {}, async (engine, project) => {
    const [first] = await screenShapes(engine, project);
    await putShapes(engine, project, [{ ...first, props: { ...first.props, route: "/app", w: 640, h: 480, state: "the menu open", steps: [{ action: "click", target: { role: "button", name: "Menu" } }] } }]);
    await expect(page.locator("[data-testid=screen]")).toHaveAttribute("data-state", "the menu open");
    const toolbar = page.getByTestId("selection-toolbar");
    await selectScreen(page, first.id);
    await page.frameLocator(`[data-screen-of="${first.id}"] iframe[data-screen-frame]`).locator("body").evaluate(() => {
      window.addEventListener("message", (event) => {
        if (event.source === window.parent && (event.data as { type?: unknown } | null)?.type === "unframed:screen:record") window.parent.postMessage({ type: "unframed:screen:paint" }, "*");
      });
    });
    holding = true;
    await toolbar.getByRole("button", { name: "Record steps" }).click();
    const recording = toolbar.getByTestId("screen-recording");
    await expect.poll(() => held.length).toBeGreaterThan(0);
    await page.waitForTimeout(1000);
    await expect(recording).toHaveText("Starting…");
    await expect(recording).toHaveAttribute("data-listening", "false");
    holding = false;
    for (const send of held.splice(0)) send();
    await expect(recording).toHaveText("1 of 50 steps", { timeout: 30_000 });
    await expect(recording).toHaveAttribute("data-listening", "true");
  });
});

test("Record steps keeps keyboard focus in the toolbar: on the recording control once it starts, and back on Record steps after Discard or Save", async ({ page }) => {
  await withRepository(page, {}, async (engine, project) => {
    const [first] = await screenShapes(engine, project);
    await putShapes(engine, project, [{ ...first, props: { ...first.props, route: "/app", w: 640, h: 480 } }]);
    const frame = frameOf(page, first.id);
    const toolbar = page.getByTestId("selection-toolbar");
    await selectScreen(page, first.id);

    const record = toolbar.getByRole("button", { name: "Record steps" });
    await record.focus();
    await page.keyboard.press("Enter");
    const recording = toolbar.getByTestId("screen-recording");
    await expect(recording).toBeFocused();
    await page.keyboard.press("Enter");
    await expect(page.getByRole("textbox", { name: "State" })).toBeFocused();
    await page.keyboard.press("Escape");
    await expect(recording).toBeFocused();
    await page.keyboard.press("Enter");
    await page.keyboard.press("Tab");
    await expect(page.getByRole("button", { name: "Discard" })).toBeFocused();
    await page.keyboard.press("Enter");
    await expect(record).toBeFocused();

    await page.keyboard.press("Enter");
    await expect(recording).toBeFocused();
    await expect(recording).toHaveText("0 of 50 steps");
    await frame.getByRole("button", { name: "Menu" }).press("Enter");
    await expect(recording).toHaveText("1 of 50 steps");
    await recording.focus();
    await page.keyboard.press("Enter");
    await page.keyboard.type("the menu open");
    await page.keyboard.press("Enter");
    await expect.poll(async () => (await screenShapes(engine, project)).length).toBe(2);
    await expect(toolbar.getByRole("button", { name: "Record steps" })).toBeFocused();
  });
});

test("at 1280 by 800 a selected Screen's toolbar keeps clear of the Screen's title, idle and while recording", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await withRepository(page, {}, async (engine, project) => {
    const [first] = await screenShapes(engine, project);
    const toolbar = page.getByTestId("selection-toolbar");
    const title = page.locator(`.tl-shape[data-shape-id="${first.id}"] [data-shape-label]`);
    await clickShape(page, first.id);
    const record = toolbar.getByRole("button", { name: "Record steps" });
    await expect(record).toBeEnabled({ timeout: 60_000 });
    const apart = async () => {
      const [bar, label] = await Promise.all([toolbar.boundingBox(), title.boundingBox()]);
      return bar!.x >= label!.x + label!.width || bar!.x + bar!.width <= label!.x || bar!.y >= label!.y + label!.height || bar!.y + bar!.height <= label!.y;
    };
    await expect(title).toBeVisible();
    await expect.poll(apart).toBe(true);
    await record.click();
    await expect(toolbar.getByTestId("screen-recording")).toHaveText("0 of 50 steps");
    await expect.poll(apart).toBe(true);
  });
});

test("at 1280 by 800 a selected Screen's pinned toolbar keeps clear of the Screen's title in every frame of a pan", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await withRepository(page, {}, async (engine, project) => {
    const [first] = await screenShapes(engine, project);
    const toolbar = page.getByTestId("selection-toolbar");
    await clickShape(page, first.id);
    await expect(toolbar.getByRole("button", { name: "Record steps" })).toBeEnabled({ timeout: 60_000 });
    await expect(toolbar).toHaveAttribute("data-side", "pinned");
    const covered = await page.evaluate(async (id) => {
      const canvas = document.querySelector<HTMLElement>(".tl-canvas")!;
      const room = canvas.getBoundingClientRect();
      const frames: number[] = [];
      for (let step = 0; step < 40; step++) {
        canvas.dispatchEvent(new WheelEvent("wheel", { bubbles: true, cancelable: true, deltaX: step < 20 ? 6 : -6, clientX: room.left + room.width / 2, clientY: room.top + room.height / 2 }));
        await new Promise((done) => requestAnimationFrame(done));
        const bar = document.querySelector("[data-testid=selection-toolbar]")!.getBoundingClientRect();
        const label = document.querySelector(`.tl-shape[data-shape-id="${id}"] [data-shape-label]`)!.getBoundingClientRect();
        if (bar.left < label.right && bar.right > label.left && bar.top < label.bottom && bar.bottom > label.top) frames.push(step);
      }
      return frames;
    }, first.id);
    expect(covered).toEqual([]);
  });
});

for (const [title, route] of [["short", "/"], ["long", "/settings/advanced/options/with/every/drawer/open/and/more"]] as const) {
  test(`at 1280 by 800 a pinned Screen toolbar stays beside or below a ${title} title until it moves above the Screen, in one step, as a pan brings the Screen down`, async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 800 });
    await withRepository(page, {}, async (engine, project) => {
      const [first] = await screenShapes(engine, project);
      await putShapes(engine, project, [{ ...first, props: { ...first.props, route } }]);
      const toolbar = page.getByTestId("selection-toolbar");
      await clickShape(page, first.id);
      await expect(toolbar.getByRole("button", { name: "Record steps" })).toBeEnabled({ timeout: 60_000 });
      await expect(toolbar).toHaveAttribute("data-side", "pinned");
      const frames = await page.evaluate(async (id) => {
        const canvas = document.querySelector<HTMLElement>(".tl-canvas")!;
        const room = canvas.getBoundingClientRect();
        const seen: Array<{ side: string; left: number; top: number; beside: boolean; below: boolean }> = [];
        for (let step = 0; step < 30; step++) {
          canvas.dispatchEvent(new WheelEvent("wheel", { bubbles: true, cancelable: true, deltaY: -6, clientX: room.left + room.width / 2, clientY: room.top + room.height / 2 }));
          await new Promise((done) => requestAnimationFrame(done));
          const element = document.querySelector<HTMLElement>("[data-testid=selection-toolbar]")!;
          const bar = element.getBoundingClientRect();
          const label = document.querySelector(`.tl-shape[data-shape-id="${id}"] [data-shape-label]`)!.getBoundingClientRect();
          seen.push({ side: element.dataset.side ?? "", left: bar.left, top: bar.top, beside: bar.left >= label.right, below: bar.top >= label.bottom });
        }
        return seen;
      }, first.id);
      expect(frames.filter((frame) => frame.side === "pinned" && !frame.beside && !frame.below)).toEqual([]);
      expect(frames.at(-1)?.side).toBe("above");
      const jumps = frames.slice(1).filter((frame, at) => Math.abs(frame.left - frames[at]!.left) > 1 || frame.top < frames[at]!.top - 1);
      expect(jumps.length).toBeLessThanOrEqual(1);
    });
  });
}

test("Record steps counts the Screen's own steps against the 50 a state takes, keeps no step past it, and still saves the 50 it kept", async ({ page }) => {
  await withRepository(page, {}, async (engine, project) => {
    const [first] = await screenShapes(engine, project);
    const carried = Array.from({ length: 48 }, () => ({ action: "type", target: { role: "textbox", name: "Search" }, text: "apples" }));
    await putShapes(engine, project, [{ ...first, props: { ...first.props, route: "/app", w: 640, h: 480, state: "apples typed", steps: carried } }]);
    const frame = frameOf(page, first.id);
    const toolbar = page.getByTestId("selection-toolbar");
    const iframe = page.locator(`[data-screen-of="${first.id}"] iframe[data-screen-frame]`);
    await clickShape(page, first.id);
    await expect(iframe).toHaveAttribute("data-interactive", "true", { timeout: 60_000 });

    await toolbar.getByRole("button", { name: "Record steps" }).click();
    const recording = toolbar.getByTestId("screen-recording");
    await expect(recording).toHaveText("48 of 50 steps");
    await expect(iframe).toHaveAttribute("data-interactive", "true", { timeout: 60_000 });
    await frame.getByRole("button", { name: "Menu" }).press("Enter");
    await expect(recording).toHaveText("49 of 50 steps");
    await frame.getByRole("textbox", { name: "Search" }).fill("pears");
    await frame.getByRole("textbox", { name: "Search" }).press("Enter");
    await expect(frame.locator("#echo")).toHaveText("pears");
    await expect(recording).toHaveText("50 of 50 steps");

    await recording.click();
    await expect(page.getByText("Recording stopped at 50 steps, the most a state takes, so what you did after that is not part of this state.")).toBeVisible();
    await page.getByRole("textbox", { name: "State" }).fill("the menu open while searching");
    const save = page.getByRole("button", { name: "Save as a new Screen" });
    await expect(save).toBeEnabled();
    await save.click();
    await expect.poll(async () => (await screenShapes(engine, project)).length).toBe(2);
    const made = (await screenShapes(engine, project)).find((shape) => shape.id !== first.id);
    expect(made.props.steps).toEqual([
      ...carried,
      { action: "click", target: { role: "button", name: "Menu" } },
      { action: "type", target: { role: "textbox", name: "Search" }, text: "pears" },
    ]);
  });
});
