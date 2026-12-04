import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Page } from "@playwright/test";
import { emptyCanvasPoint, openCanvas, shapeOnScreen } from "./canvas.ts";
import { clickShape, composer, toolbar } from "./generation.ts";
import { emptyMedia, putRecords } from "./media.ts";
import { artifactColumn, backToChats, chatTitle, createChat, engineChat, engineChats, expect, openedChat, promptBox, rail, startDetectingEngine, tabs, test, userTexts } from "./agent.ts";
import type { TestEngine } from "../../engine/test/engineProcess.ts";
import { expectSlot, expectToken, inBothSchemes } from "./kit.ts";
import { artifactShape } from "./artifacts.ts";

const at = (day: number) => `2026-09-${String(day).padStart(2, "0")}T10:00:00.000Z`;

/**
 * Alpha and Beta pages, Beta far enough below Alpha that the tray opened on Alpha leaves it
 * clear; "About alpha" knows Alpha, the newer "About both" knows both.
 */
const twoPages = async (page: Page, engine: TestEngine): Promise<{ alpha: string; both: string }> => {
  await openCanvas(page, engine);
  const [alpha1, beta] = artifactColumn([
    { id: "shape:p1", title: "Alpha" },
    { id: "shape:p2", title: "Beta" },
  ]);
  await putRecords(engine, [alpha1, { ...beta!, y: 520 }]);
  const alpha = await createChat(engine, { title: "About alpha", tags: ["shape:p1"], createdAt: at(1) });
  const both = await createChat(engine, { title: "About both", tags: ["shape:p1", "shape:p2"], createdAt: at(2) });
  await openCanvas(page, engine);
  return { alpha, both };
};

const target = (page: Page) => composer(page).getByTestId("agent-target");
const switchTo = async (page: Page, choice: string) => {
  await target(page).getByTestId("agent-target-line").click();
  await page.getByRole("menuitemradio", { name: choice }).click();
};
const chips = (page: Page) => composer(page).getByRole("list", { name: "Context" }).getByRole("listitem");

test("an empty page's bar is Agent alone; its tray has one frame", async ({ page, agent }) => {
  await openCanvas(page, agent);
  await putRecords(agent, [artifactShape({ id: "shape:empty", kind: "page", ref: "170", at: { x: 0, y: 0 } })]);
  await clickShape(page, "shape:empty");
  await expect(toolbar(page).locator("button:not([data-testid='style-row'] *)")).toHaveText(["Agent"]);
  await expect(toolbar(page).locator("[data-slot='separator']")).toBeHidden();
  // The same gap on every side of the button, inside the bar's border.
  const insets = await toolbar(page).evaluate((bar) => {
    const outer = bar.getBoundingClientRect();
    const inner = bar.querySelector("button")!.getBoundingClientRect();
    const border = parseFloat(getComputedStyle(bar).borderTopWidth);
    return [inner.top - outer.top, outer.right - inner.right, outer.bottom - inner.bottom, inner.left - outer.left].map((gap) => Math.round(gap - border));
  });
  expect(new Set(insets).size).toBe(1);
  await toolbar(page).getByRole("button", { name: "Agent" }).click();
  await expect(promptBox(composer(page))).toBeVisible();
  // The tray draws its own shell; the floating element around it draws none.
  await expect(toolbar(page)).toHaveCSS("border-top-width", "0px");
  await expect(toolbar(page)).toHaveCSS("background-color", "rgba(0, 0, 0, 0)");
  // The prompt box hugs its placeholder, then scrolls from its 180 px cap.
  const scroller = composer(page).locator("[data-scrolls='true']").first();
  const fits = () => scroller.evaluate((element) => element.scrollHeight <= element.clientHeight);
  expect(await fits()).toBe(true);
  await promptBox(composer(page)).click();
  for (let line = 0; line < 12; line++) await page.keyboard.press("Shift+Enter");
  expect(await fits()).toBe(false);
  expect((await scroller.boundingBox())!.height).toBe(180);
});

test("Agent on the toolbar is an outline button, and opens the Agent tray saying which chat the message continues, with the switch", async ({ page, agent }) => {
  await twoPages(page, agent);
  await clickShape(page, "shape:p1");
  const button = toolbar(page).getByRole("button", { name: "Agent" });
  await expectSlot(button, "button");
  await page.mouse.move(10, 10);
  await expectToken(button, "background-color", "--button-outline-surface");
  await expect(button.locator("svg")).toHaveCount(1);
  await button.click();

  await expect(composer(page)).toHaveAttribute("data-tray", "agent");
  await expect(target(page)).toContainText("Agent");
  await expect(target(page).getByTestId("agent-target-line")).toHaveText("Continue “About both”");
  await switchTo(page, "New chat");
  await expect(target(page).getByTestId("agent-target-line")).toHaveText("New chat");
  await switchTo(page, "Continue “About both”");
  await expect(target(page).getByTestId("agent-target-line")).toHaveText("Continue “About both”");

  // Close (Esc) closes it; so does Escape.
  await target(page).getByRole("button", { name: "Close (Esc)" }).click();
  await expect(composer(page)).toHaveCount(0);
  await toolbar(page).getByRole("button", { name: "Agent" }).click();
  // The box takes the keyboard as the tray opens; Escape from there closes it.
  await expect(promptBox(composer(page))).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(composer(page)).toHaveCount(0);
  await expect(toolbar(page).getByRole("button", { name: "Agent" })).toBeVisible();

  // Nothing the chats know selected: a new chat, and nothing to switch to.
  await clickShape(page, "shape:sample-subject");
  await toolbar(page).getByRole("button", { name: "Agent" }).click();
  await expect(target(page).getByTestId("agent-target-line")).toHaveText("New chat");
  await target(page).getByTestId("agent-target-line").click();
  await expect(page.getByRole("menuitemradio", { name: "No earlier chat on this selection" })).toBeDisabled();
  await page.keyboard.press("Escape");
});

test("while the tray is open a clicked shape joins the context and stays selected; clicking empty canvas closes the tray", async ({ page, agent }) => {
  await twoPages(page, agent);
  await clickShape(page, "shape:p1");
  await toolbar(page).getByRole("button", { name: "Agent" }).click();
  await expect(chips(page)).toHaveText(["Alpha"]);
  await expect(target(page).getByTestId("agent-target-line")).toHaveText("Continue “About both”");

  await clickShape(page, "shape:p2");
  await expect(chips(page)).toHaveText(["Alpha", "Beta"]);
  // Again, past tldraw's double-click window: a double click would start a new prompt.
  await page.waitForTimeout(600);
  await clickShape(page, "shape:p2");
  await expect(chips(page)).toHaveText(["Alpha", "Beta"]);
  await promptBox(composer(page)).click();
  await page.keyboard.press("Escape");
  await expect(composer(page)).toHaveCount(0);

  // Both stayed selected: the tray opens on them again.
  await toolbar(page).getByRole("button", { name: "Agent" }).click();
  await expect(chips(page)).toHaveText(["Alpha", "Beta"]);
  const empty = await emptyCanvasPoint(page);
  await page.mouse.click(empty.x, empty.y);
  await expect(composer(page)).toHaveCount(0);
});

test("Send opens the chat it continues, then the message goes there; a new chat is tagged with the selected artifacts", async ({ page, agent }) => {
  const { both } = await twoPages(page, agent);
  await clickShape(page, "shape:p1");
  await toolbar(page).getByRole("button", { name: "Agent" }).click();
  await promptBox(composer(page)).pressSequentially("what is on this page?");
  await promptBox(composer(page)).press("Enter");
  await expect(composer(page)).toHaveCount(0);
  await expect(openedChat(page)).toBeVisible();
  await expect(chatTitle(openedChat(page))).toHaveText("About both");
  await expect(openedChat(page).locator("[data-role='user']").last()).toContainText("what is on this page?");
  await expect(openedChat(page).locator("[data-role='assistant']").last()).not.toBeEmpty();
  expect(await userTexts(agent, both)).toEqual(["what is on this page?"]);

  await expect(toolbar(page).getByRole("button", { name: "Agent" })).toBeVisible();
  await clickShape(page, "shape:p2");
  await toolbar(page).getByRole("button", { name: "Agent" }).click();
  await expect(chips(page)).toHaveText(["Beta"]);
  await switchTo(page, "New chat");
  await promptBox(composer(page)).pressSequentially("start over on beta");
  await promptBox(composer(page)).press("Enter");
  await expect(openedChat(page).locator("[data-role='user']").last()).toContainText("start over on beta");
  const fresh = (await engineChats(agent)).find((chat) => chat.preview.startsWith("start over on beta"))!;
  expect((await engineChat(agent, fresh.id)).tags).toEqual(["shape:p2"]);
  await backToChats(page);
  await expect(tabs(page).and(page.locator("[aria-current='true']"))).toHaveAttribute("data-chat-id", fresh.id);
});

test("the toolbar's tray says what went wrong itself, since the rail is closed", async ({ page, agent }) => {
  await twoPages(page, agent);
  await clickShape(page, "shape:p1");
  await toolbar(page).getByRole("button", { name: "Agent" }).click();
  await expect(target(page)).toBeVisible();
  // Above the chips: the header saying which chat this joins.
  expect(await composer(page).evaluate((element) => {
    const chipRow = element.querySelector("[aria-label='Context']")!;
    const line = element.querySelector("[data-testid='agent-target']")!;
    return chipRow.compareDocumentPosition(line) & Node.DOCUMENT_POSITION_PRECEDING;
  })).toBeTruthy();
  await page.evaluate(() => {
    const transfer = new DataTransfer();
    transfer.items.add(new File([new Uint8Array(51 * 1024 * 1024)], "huge.bin", { type: "application/octet-stream" }));
    const tray = document.querySelector("[data-testid='composer'] [data-testid='agent-tray']")!;
    for (const type of ["dragenter", "drop"]) tray.dispatchEvent(new DragEvent(type, { bubbles: true, cancelable: true, dataTransfer: transfer }));
  });
  await expect(composer(page).getByRole("alert")).toHaveText("'huge.bin' exceeds the 50 MB attachment limit.");
  await expect(rail(page)).toHaveCount(0);
});

test("with no provider ready, the toolbar's Agent tooltip is the provider's message", async ({ page }) => {
  const engine = await startDetectingEngine(await mkdtemp(join(tmpdir(), "unframed-agent-toolbar-")));
  try {
    await openCanvas(page, engine);
    await clickShape(page, "shape:sample-subject");
    // The first hover asks for the statuses; the tooltip reads the message once they are in.
    await toolbar(page).getByRole("button", { name: "Agent" }).hover();
    await expect(toolbar(page).getByRole("button", { name: "Agent" })).toHaveAttribute("title", "Claude is not installed or not on PATH.", { timeout: 15_000 });
  } finally {
    await engine.dispose();
  }
});

test("a selected image or video shows one toolbar, Unframed's, and none of tldraw's media bars", async ({ page, agent }) => {
  await openCanvas(page, agent);
  await putRecords(agent, [emptyMedia("shape:still", "image", "180", { x: -300, y: 300 }), emptyMedia("shape:clip", "video", "181", { x: 100, y: 300 })]);
  for (const id of ["shape:still", "shape:clip"]) {
    // The card's centre holds Choose file; its corner selects it.
    const box = (await shapeOnScreen(page, id).boundingBox())!;
    await page.mouse.click(box.x + 12, box.y + 12);
    await expect(toolbar(page)).toBeVisible();
    await page.waitForTimeout(300);
    await expect(page.locator(".tlui-contextual-toolbar")).toHaveCount(0);
    await expect(page.getByRole("button", { name: /Replace media|Alternative text|Alt text/i })).toHaveCount(0);
  }
});
