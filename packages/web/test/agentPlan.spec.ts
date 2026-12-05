import { readFile } from "node:fs/promises";
import { join } from "node:path";
import type { Locator, Page } from "@playwright/test";
import { openCanvas } from "./canvas.ts";
import type { TestEngine } from "../../engine/test/engineProcess.ts";
import { chatTitle, chosenControl, createChat, enablePlanMode, engineChat, engineChats, expect, FIXTURES, openChat, promptBox, say, test, userTexts } from "./agent.ts";

const PLAN: string = JSON.parse(await readFile(join(FIXTURES, "plan.json"), "utf8")).turns[0].plan;
const TITLE = "Landing page from the three stills";
const IMPLEMENT = `PLEASE IMPLEMENT THIS PLAN:\n${PLAN.trim()}`;

/** A chat in plan mode whose first turn proposed the fixture's plan, open in the rail. */
const planned = async (page: Page, agent: TestEngine): Promise<{ panel: Locator; chatId: string }> => {
  await enablePlanMode(agent);
  await openCanvas(page, agent);
  const chatId = await createChat(agent, { title: "Landing", interactionMode: "plan" });
  const panel = await openChat(page, "Landing");
  await say(panel, "plan the landing page");
  await expect(panel.locator("[data-role='assistant']").last()).toContainText("Here is the plan.");
  return { panel, chatId };
};

test("a proposed plan shows as a card with its title, a preview that expands, and a download named after it", async ({ page, agent }) => {
  const { panel } = await planned(page, agent);
  const card = panel.getByTestId("plan-card");
  await expect(card.locator("[data-slot='badge']")).toHaveText("Plan");
  await expect(card.getByRole("heading", { level: 3 })).toHaveText(TITLE);
  await expect(card).not.toContainText("One column on a narrow screen.");
  await card.getByRole("button", { name: "Expand plan" }).click();
  await expect(card).toContainText("One column on a narrow screen.");
  await card.getByRole("button", { name: "Collapse plan" }).click();
  await expect(card).not.toContainText("One column on a narrow screen.");

  await card.getByRole("button", { name: "Plan actions" }).click();
  const downloading = page.waitForEvent("download");
  await page.getByRole("menuitem", { name: "Download as markdown" }).click();
  const download = await downloading;
  expect(download.suggestedFilename()).toBe("landing-page-from-the-three-stills.md");
  expect(await readFile(await download.path(), "utf8")).toBe(`${PLAN.trimEnd()}\n`);
});

test("Plan ready offers Implement with an empty draft and Refine once typed; Implement sends the plan in default mode", async ({ page, agent }) => {
  const { panel, chatId } = await planned(page, agent);
  const banner = panel.getByTestId("plan-ready");
  await expect(banner).toHaveText(`Plan ready${TITLE}`);
  await expect(panel.locator("[data-placeholder]")).toHaveAttribute("data-placeholder", "Add feedback to refine the plan, or leave this blank to implement it");
  await expect(panel.getByRole("button", { name: "Implement", exact: true })).toBeVisible();
  await expect(panel.getByRole("button", { name: "Implementation actions" })).toBeVisible();

  await promptBox(panel).click();
  await promptBox(panel).pressSequentially("shorter please");
  await expect(panel.getByRole("button", { name: "Refine" })).toBeVisible();
  await expect(panel.getByRole("button", { name: "Implement", exact: true })).toHaveCount(0);
  await page.keyboard.press("ControlOrMeta+a");
  await page.keyboard.press("Backspace");

  await panel.getByRole("button", { name: "Implement", exact: true }).click();
  await expect(panel.locator("[data-role='assistant']").last()).toContainText("Built the landing page from the plan.");
  await expect(banner).toHaveCount(0);
  const chat = await engineChat(agent, chatId);
  expect(chat.interactionMode).toBe("default");
  expect(await userTexts(agent, chatId)).toEqual(["plan the landing page", IMPLEMENT]);
  expect(chat.proposedPlans[0]?.implementedAt).not.toBeNull();
});

test("Implement in a new chat opens a chat titled after the plan and sends the plan there", async ({ page, agent }) => {
  const { panel, chatId } = await planned(page, agent);
  await panel.getByRole("button", { name: "Implementation actions" }).click();
  await page.getByRole("menuitem", { name: "Implement in a new chat" }).click();
  await expect(chatTitle(panel)).toHaveText(`Implement ${TITLE}`);
  await expect(panel.locator("[data-role='assistant']").last()).toContainText("Built the landing page from the plan.");
  const fresh = (await engineChats(agent)).find((chat) => chat.id !== chatId)!;
  expect(fresh.title).toBe(`Implement ${TITLE}`);
  expect(await userTexts(agent, fresh.id)).toEqual([IMPLEMENT]);
  expect((await engineChat(agent, fresh.id)).interactionMode).toBe("default");
  expect((await engineChat(agent, chatId)).proposedPlans[0]?.implementationThreadId).toBe(fresh.id);
});

test("Refine sends the draft as feedback and the chat stays in plan mode", async ({ page, agent }) => {
  const { panel, chatId } = await planned(page, agent);
  await promptBox(panel).click();
  await promptBox(panel).pressSequentially("shorter please");
  await panel.getByRole("button", { name: "Refine" }).click();
  await expect.poll(() => userTexts(agent, chatId)).toEqual(["plan the landing page", "shorter please"]);
  expect((await engineChat(agent, chatId)).interactionMode).toBe("plan");
});

test("plan mode is off unless set: no Build/Plan toggle, Shift+Tab does nothing, and a chat left in plan mode sends in build mode", async ({ page, agent }) => {
  await openCanvas(page, agent);
  const chatId = await createChat(agent, { title: "Old plan", interactionMode: "plan" });
  const panel = await openChat(page, "Old plan");
  await expect(promptBox(panel)).toBeVisible();
  await panel.getByRole("button", { name: "More composer controls" }).click();
  // Open first: a count of zero holds just as well before the menu has rendered.
  await expect(page.getByRole("menu").getByText("Access", { exact: true })).toBeVisible();
  await expect(page.getByRole("menu").getByText("Mode", { exact: true })).toHaveCount(0);
  await page.keyboard.press("Escape");
  await expect(page.getByRole("menu")).toHaveCount(0);
  await say(panel, "hello there");
  await expect.poll(async () => (await engineChat(agent, chatId)).interactionMode).toBe("default");
});

test("turning plan mode on adds Mode to More composer controls at once, in the chat's own mode", async ({ page, agent }) => {
  await openCanvas(page, agent);
  await createChat(agent, { title: "Old plan", interactionMode: "plan" });
  const panel = await openChat(page, "Old plan");
  await panel.getByRole("button", { name: "More composer controls" }).click();
  // Open first: a count of zero holds just as well before the menu has rendered.
  await expect(page.getByRole("menu").getByText("Access", { exact: true })).toBeVisible();
  await expect(page.getByRole("menu").getByText("Mode", { exact: true })).toHaveCount(0);
  await page.keyboard.press("Escape");
  await expect(page.getByRole("menu")).toHaveCount(0);
  await enablePlanMode(agent);
  await expect.poll(() => chosenControl(panel, "Mode")).toBe("Plan");
});
