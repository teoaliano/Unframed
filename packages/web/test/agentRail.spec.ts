import type { Locator, Page } from "@playwright/test";
import { openCanvas } from "./canvas.ts";
import { agentChromeButton, chatList, chatRow, createChat, expect, openChat, openedChat, openRail, rail, rpcOf, sidebarPanel, tabs, test } from "./agent.ts";
import { expectSlot, expectToken, inBothSchemes, resolvedColor, styleOf } from "./kit.ts";

const computed = (locator: Locator, ...names: string[]) =>
  locator.evaluate((element, names) => {
    const style = getComputedStyle(element);
    return Object.fromEntries(names.map((name) => [name, style.getPropertyValue(name)]));
  }, names);

/** The transitions running on the sidebar's panel right after the Agent icon opens it: which properties move. */
const transitionsOnOpen = (page: Page) =>
  page.evaluate(
    () =>
      new Promise<string[]>((resolve) => {
        const panel = document.querySelector<HTMLElement>("[data-testid='sidebar-panel']")!;
        document.querySelector<HTMLElement>("[data-testid='sidebar'] button[aria-label='Agent']")!.click();
        requestAnimationFrame(() => requestAnimationFrame(() => resolve(panel.getAnimations().map((animation) => (animation as CSSTransition).transitionProperty).sort())));
      }),
  );

const settled = (page: Page) => sidebarPanel(page).evaluate((element) => Promise.all(element.getAnimations().map((animation) => animation.finished)));

test("the Agent icon slides the panel in beside the sidebar under the top bar, full height, and a second click slides it out and removes the list", async ({ page, agent }) => {
  await openCanvas(page, agent);
  await expect(agentChromeButton(page)).toBeVisible();

  expect(await transitionsOnOpen(page)).toEqual(["opacity", "transform"]);
  const panel = sidebarPanel(page);
  await expect(panel).toHaveAttribute("data-state", "open");
  await expect(panel).toHaveAttribute("data-section", "agent");
  expect(await computed(panel, "width", "transition-property", "transition-duration", "transition-timing-function")).toEqual({
    width: "380px",
    "transition-property": "transform, opacity",
    "transition-duration": "0.26s, 0.2s",
    "transition-timing-function": "cubic-bezier(0.32, 0.72, 0, 1), ease-out",
  });
  await expect.poll(async () => (await computed(panel, "opacity")).opacity).toBe("1");
  // Opacity can reach 1 a frame before the slide's last fraction of a pixel.
  await expect.poll(async () => ["none", "matrix(1, 0, 0, 1, 0, 0)"].includes((await computed(panel, "transform")).transform ?? "")).toBe(true);
  const icons = (await page.getByTestId("sidebar").boundingBox())!;
  const box = (await panel.boundingBox())!;
  expect(box.x).toBeCloseTo(icons.x + icons.width, 0);
  // It runs from the top bar's bottom border to the window's bottom.
  expect(box.y).toBe(36);
  expect(box.y + box.height).toBe(page.viewportSize()!.height);
  expect((await page.locator("[data-slot='top-bar-body']").boundingBox())!.x).toBe(0);
  await expect(page.getByRole("button", { name: "Settings", exact: true })).toBeVisible();

  // The zoom controls and the bottom toolbar move out beside the panel.
  expect((await page.locator(".tlui-navigation-panel").boundingBox())!.x).toBeGreaterThanOrEqual(box.x + box.width);
  expect((await page.getByTestId("bottom-toolbar").boundingBox())!.x).toBeGreaterThanOrEqual(box.x + box.width);

  // A second click runs the faster exit, then the list leaves the page.
  await agentChromeButton(page).click();
  await expect(panel).toHaveAttribute("data-state", "closed");
  // The bottom row stays beside the panel until its exit ends, so it never jumps under the panel still sliding out.
  const duringExit = await page.evaluate(() => ({
    leaving: document.querySelector("[data-slot='sidebar-panel']")!.hasAttribute("data-section"),
    zoomLeft: document.querySelector(".tlui-navigation-panel")!.getBoundingClientRect().left,
  }));
  expect(duringExit.leaving).toBe(true);
  expect(duringExit.zoomLeft).toBeGreaterThanOrEqual(box.x + box.width);
  expect(await computed(panel, "transition-duration")).toEqual({ "transition-duration": "0.2s, 0.16s" });
  await expect(rail(page)).toHaveCount(0);
  expect((await page.locator(".tlui-navigation-panel").boundingBox())!.x).toBe(icons.x + icons.width);

  // Reopened, it comes back at rest.
  await openRail(page);
});

test("with reduced motion the panel only fades, and still removes the list once closed", async ({ page, agent }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await openCanvas(page, agent);
  expect(await transitionsOnOpen(page)).toEqual(["opacity"]);
  const panel = sidebarPanel(page);
  expect(await computed(panel, "transform", "transition-property", "transition-duration")).toEqual({
    transform: "none",
    "transition-property": "opacity",
    "transition-duration": "0.16s",
  });
  await expect.poll(async () => (await computed(panel, "opacity")).opacity).toBe("1");
  await agentChromeButton(page).click();
  await expect(panel).toHaveAttribute("data-state", "closed");
  expect((await computed(panel, "transform")).transform).toBe("none");
  await expect(rail(page)).toHaveCount(0);
});

test("the Agent panel is on the kit: the sidebar's solid surface with a right border, kit header buttons, rows with a kit actions menu, a kit search field, and a chat header with Back", async ({ page, agent }) => {
  await openCanvas(page, agent);
  for (const [index, title] of ["First", "Second", "Third"].entries()) await createChat(agent, { title, createdAt: `2026-09-0${index + 1}T10:00:00.000Z` });
  const panel = await openRail(page);
  await chatRow(page, "Third").click();
  await openedChat(page).getByRole("button", { name: "Back to chats" }).click();
  await expect(chatRow(page, "Third")).toHaveAttribute("aria-current", "true");
  await inBothSchemes(page, async () => {
    await page.mouse.move(1000, 400);
    // A solid surface, not glass: spec 12's budget decides, and the glass rail crossed spec 02's pan budget.
    await expectToken(sidebarPanel(page), "background-color", "--sidebar-surface");
    await expectToken(sidebarPanel(page), "border-right-color", "--sidebar-border");
    await expect(panel.getByRole("heading", { name: "Agent" })).toBeVisible();
    for (const name of ["Search chats", "New chat", "Clear all chats"]) await expectSlot(panel.getByRole("button", { name, exact: true }), "tooltip-trigger");

    // The open chat's row on the list's active surface, the rest on none.
    await expectToken(chatRow(page, "Third"), "background-color", "--chat-list-row-surface-active");
    expect(await styleOf(chatRow(page, "Second"), "background-color")).toBe("rgba(0, 0, 0, 0)");

    const actions = chatList(page).getByRole("button", { name: "Second actions" });
    await chatRow(page, "Second").hover();
    await expectSlot(actions, "tooltip-trigger");
    await actions.click();
    const popup = page.locator("[data-slot='menu-popup']");
    await expect(popup).toBeVisible();
    expect(await styleOf(popup, "background-color")).toBe(await resolvedColor(page, "var(--menu-surface)"));
    await expectSlot(popup.getByRole("menuitem", { name: "Rename" }), "menu-item");
    await page.keyboard.press("Escape");
    await expect(popup).toHaveCount(0);

    await panel.getByRole("button", { name: "Search chats" }).click();
    const field = panel.getByRole("textbox", { name: "Search chats" });
    await expectSlot(field, "input");
    await field.press("Escape");
    await expect(field).toHaveCount(0);
  });

  const chat = await openChat(page, "Second");
  await expectSlot(chat.getByRole("button", { name: "Back to chats" }), "tooltip-trigger");
  await expectSlot(chat.getByRole("button", { name: "Second actions" }), "tooltip-trigger");
  await expect(chat.getByRole("heading", { level: 2 })).toHaveText("Second");
});

test("a chat opens over the list in the panel; Escape in its menus closes only the menu, and outside a field goes back to the list", async ({ page, agent }) => {
  await createChat(agent, { title: "Brief" });
  await openCanvas(page, agent);
  const panel = await openRail(page);
  await chatRow(page, "Brief").click();
  await expect(panel).toHaveAttribute("data-view", "chat");
  await expect(chatList(page)).toHaveCount(0);
  await expect(panel.getByRole("heading", { level: 2 })).toHaveText("Brief");

  await panel.getByRole("button", { name: "More composer controls" }).click();
  await expect(page.getByRole("menu")).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page.getByRole("menu")).toHaveCount(0);
  await expect(panel).toHaveAttribute("data-view", "chat");

  // On a focused button, the first Escape closes its tooltip and the next one goes back.
  await panel.getByRole("button", { name: "Back to chats" }).focus();
  await expect(page.locator("[data-slot='tooltip-popup']")).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page.locator("[data-slot='tooltip-popup']")).toHaveCount(0);
  await expect(panel).toHaveAttribute("data-view", "chat");
  await page.keyboard.press("Escape");
  await expect(panel).toHaveAttribute("data-view", "list");
  await expect(chatRow(page, "Brief")).toBeFocused();

});

test.describe("on a window narrower than 1280 px", () => {
  test.use({ viewport: { width: 1200, height: 760 } });

  test("a chat opens over the list in the panel even when the layout floats chats", async ({ page, agent }) => {
    await (await rpcOf(agent)).call("preferences.set", { key: "agent.chatLayout", value: "window" });
    await createChat(agent, { title: "Brief" });
    await openCanvas(page, agent);
    const panel = await openRail(page);
    await chatRow(page, "Brief").click();
    await expect(sidebarPanel(page)).toHaveAttribute("data-state", "open");
    await expect(panel).toHaveAttribute("data-view", "chat");
    await expect(page.locator("aside[aria-label='Agent'][data-layout='window']")).toHaveCount(0);
    await panel.getByRole("button", { name: "Back to chats" }).click();
    await expect(tabs(page)).toHaveCount(1);
  });
});

test("the Agent panel resizes from its right edge from 320 to 640 px, the bottom row and toasts follow it, and the width is remembered", async ({ page, agent }) => {
  await page.setViewportSize({ width: 1920, height: 900 });
  await openCanvas(page, agent);
  await openRail(page);
  const panel = sidebarPanel(page);
  await settled(page);
  const left = (await panel.boundingBox())!.x;
  const grip = panel.getByRole("separator", { name: "Resize sidebar" });
  const drag = async (dx: number) => {
    const box = (await grip.boundingBox())!;
    const from = { x: box.x + box.width / 2, y: box.y + box.height / 2 };
    await page.mouse.move(from.x, from.y);
    await page.mouse.down();
    for (let step = 1; step <= 8; step++) await page.mouse.move(from.x + (dx * step) / 8, from.y);
    await page.mouse.up();
  };
  await drag(120);
  await expect.poll(async () => Math.round((await panel.boundingBox())!.width)).toBe(500);
  await expect.poll(async () => (await page.locator(".tlui-navigation-panel").boundingBox())!.x).toBeGreaterThanOrEqual(left + 500);
  expect((await page.getByTestId("bottom-toolbar").boundingBox())!.x).toBeGreaterThanOrEqual(left + 500);
  const toastOffset = () =>
    page.evaluate(() => {
      const probe = document.body.appendChild(document.createElement("div"));
      probe.style.width = "var(--toast-start-offset)";
      const width = probe.getBoundingClientRect().width;
      probe.remove();
      return width;
    });
  expect(await toastOffset()).toBe(left + 500);
  await drag(1000);
  await expect.poll(async () => Math.round((await panel.boundingBox())!.width)).toBe(640);
  await drag(-1000);
  await expect.poll(async () => Math.round((await panel.boundingBox())!.width)).toBe(320);
  await grip.focus();
  await page.keyboard.press("ArrowRight");
  await expect.poll(async () => Math.round((await panel.boundingBox())!.width)).toBe(336);
  await expect
    .poll(async () => (await (await agent.rpc()).call("preferences.get", { keys: ["agent.rail"] })).values["agent.rail"])
    .toEqual({ w: 336 });

  await page.reload();
  await openRail(page);
  await settled(page);
  await expect.poll(async () => Math.round((await sidebarPanel(page).boundingBox())!.width)).toBe(336);

  await page.setViewportSize({ width: 1280, height: 900 });
  await sidebarPanel(page).getByRole("separator", { name: "Resize sidebar" }).focus();
  for (let press = 0; press < 20; press++) await page.keyboard.press("ArrowRight");
  await expect.poll(async () => Math.round((await sidebarPanel(page).boundingBox())!.width)).toBe(440);
});
