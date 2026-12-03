import type { Page } from "@playwright/test";
import { openCanvas } from "./canvas.ts";
import { clickShape } from "./generation.ts";
import { putRecords } from "./media.ts";
import { artifactColumn, chatList, chatNames, chatRow, createChat, engineChat, engineChats, expect, openChat, openedChat, openRail, sendThrough, tabs, test } from "./agent.ts";

const at = (day: number) => `2026-09-${String(day).padStart(2, "0")}T10:00:00.000Z`;
const ago = (days: number) => new Date(Date.now() - days * 86_400_000).toISOString();

const section = (page: Page, name: string) => chatList(page).getByRole("region", { name, exact: true });
const actions = (page: Page, name: string) => chatList(page).getByRole("button", { name: `${name} actions`, exact: true });
const openActions = async (page: Page, name: string) => {
  await chatRow(page, name).hover();
  await actions(page, name).click();
};

test("the list holds every chat of the project: waiting ones under Active, the rest by the day they last moved, latest first", async ({ page, agent }) => {
  await openCanvas(page, agent);
  await openRail(page);
  await expect(chatList(page).getByText("No chats yet", { exact: true })).toBeVisible();

  // A name moves a chat to now, so the chats from earlier days keep their default name.
  await createChat(agent, { createdAt: at(1) });
  await createChat(agent, { createdAt: ago(3) });
  await createChat(agent, { createdAt: ago(1) });
  await createChat(agent, { title: "Earlier today" });
  await createChat(agent, { title: "Latest" });
  const parked = await createChat(agent, { title: "Parked", runtimeMode: "approval-required" });
  await sendThrough(agent, parked, "clean the build please");

  await expect(chatList(page).locator("section > h3")).toHaveText(["Active", "Today", "Yesterday", "Previous 7 days", "Older"]);
  for (const [name, count] of [["Active", 1], ["Today", 2], ["Yesterday", 1], ["Previous 7 days", 1], ["Older", 1]] as const) await expect(section(page, name).locator("[data-chat-id]")).toHaveCount(count);
  await expect(chatNames(page).first()).toHaveText("Parked");
  await expect(section(page, "Today").locator("[data-chat-id] > span:first-child")).toHaveText(["Latest", "Earlier today"]);
  await expect(chatRow(page, "Parked").getByTestId("chat-status")).toHaveAttribute("data-status", "waiting");
  await expect(chatRow(page, "Parked")).toContainText("Waiting for your approval");
  await expect(chatList(page).getByText("No chats yet", { exact: true })).toHaveCount(0);

  // The open chat's header shows its turn running.
  const chat = await openChat(page, "Parked");
  await expect(chat.locator("header").getByTestId("chat-status")).toHaveAttribute("data-status", "running");
});

test("with no chats the list explains the agent, and its New chat opens a new chat", async ({ page, agent }) => {
  await openCanvas(page, agent);
  await openRail(page);
  const empty = chatList(page).getByTestId("chat-list-empty");
  await expect(empty.getByText("No chats yet", { exact: true })).toBeVisible();
  await expect(empty.getByText("Ask the agent about the board, or tell it what to make or change. Select shapes first to start the chat on them.", { exact: true })).toBeVisible();
  await empty.getByRole("button", { name: "New chat" }).click();
  await expect(openedChat(page).getByRole("button", { name: "Send" })).toBeVisible();
});

test("a row's status: a dot while it waits, a checkmark once it finished unseen, a warning when it failed, nothing when idle or once viewed", async ({ page, agent }) => {
  await openCanvas(page, agent);
  const idle = await createChat(agent, { title: "Idle", createdAt: at(1) });
  const done = await createChat(agent, { title: "Done", createdAt: at(2) });
  const failed = await createChat(agent, { title: "Failed", createdAt: at(3) });
  const waiting = await createChat(agent, { title: "Waiting", createdAt: at(4), runtimeMode: "approval-required" });
  await sendThrough(agent, waiting, "clean the build please");

  const panel = await openRail(page);
  const row = (name: string) => chatRow(page, name);
  await expect(row("Waiting").getByTestId("chat-status")).toHaveAttribute("data-status", "waiting");
  await expect(row("Idle").getByTestId("chat-status")).toHaveCount(0);

  // Chats that finish unseen keep a mark until opened.
  await sendThrough(agent, done, "show me the formatting");
  await expect(row("Done").getByTestId("chat-status")).toHaveAttribute("data-status", "finished");
  await sendThrough(agent, failed, "break it");
  await expect(row("Failed").getByTestId("chat-status")).toHaveAttribute("data-status", "failed");

  await row("Done").click();
  await panel.getByRole("button", { name: "Back to chats" }).click();
  await expect(row("Done")).toHaveAttribute("aria-current", "true");
  await expect(row("Done").getByTestId("chat-status")).toHaveCount(0);
  await expect(row("Failed").getByTestId("chat-status")).toHaveAttribute("data-status", "failed");

  // The open chat is viewed, so a turn that finishes in it leaves no checkmark.
  const open = await openChat(page, "Idle");
  await sendThrough(agent, idle, "show me the formatting");
  await expect(open.locator("[data-role='assistant']")).toHaveCount(1, { timeout: 15_000 });
  await open.getByRole("button", { name: "Back to chats" }).click();
  await expect(row("Idle").getByTestId("chat-status")).toHaveCount(0);
});

test("Rename puts a field on the row: Enter and blur commit, Escape abandons, an empty name falls back to the default", async ({ page, agent }) => {
  await openCanvas(page, agent);
  const chatId = await createChat(agent);
  await sendThrough(agent, chatId, "name this chat please");
  const panel = await openRail(page);
  await expect(chatNames(page)).toHaveText(["A named conversation"]);
  const rename = panel.getByRole("textbox", { name: "Rename chat" });
  const startRename = async (name: string) => {
    await openActions(page, name);
    await page.getByRole("menu", { name: `${name} actions` }).getByRole("menuitem", { name: "Rename" }).click();
  };

  await startRename("A named conversation");
  await expect(rename).toBeFocused();
  await expect(rename).toHaveAttribute("data-slot", "input");
  await expect(rename).toHaveValue("A named conversation");
  await rename.fill("Brief");
  await rename.press("Enter");
  await expect(rename).toHaveCount(0);
  await expect(chatNames(page)).toHaveText(["Brief"]);
  await expect.poll(async () => (await engineChat(agent, chatId)).title).toBe("Brief");
  expect((await engineChat(agent, chatId)).titledBy).toBe("user");

  await startRename("Brief");
  await rename.fill("Not this");
  await rename.press("Escape");
  await expect(rename).toHaveCount(0);
  await expect(chatNames(page)).toHaveText(["Brief"]);

  await startRename("Brief");
  await rename.fill("Blurred");
  await panel.getByRole("heading", { name: "Agent" }).click();
  await expect(chatNames(page)).toHaveText(["Blurred"]);
  await expect.poll(async () => (await engineChat(agent, chatId)).title).toBe("Blurred");

  // Clearing the name lets the row fall back to the opening words, and the agent may name it again.
  await startRename("Blurred");
  await rename.fill("");
  await rename.press("Enter");
  await expect(chatNames(page)).toHaveText(["name this chat please"]);
  await expect.poll(async () => (await engineChat(agent, chatId)).titledBy).toBeNull();
});

test("the rename field stops at the longest name a chat keeps, so a long name is never cut after Enter", async ({ page, agent }) => {
  await openCanvas(page, agent);
  await createChat(agent, { title: "Launch", createdAt: at(1) });
  const panel = await openRail(page);
  await openActions(page, "Launch");
  await page.getByRole("menu", { name: "Launch actions" }).getByRole("menuitem", { name: "Rename" }).click();
  const rename = panel.getByRole("textbox", { name: "Rename chat" });
  await rename.press("ControlOrMeta+a");
  const typed = "Aleksandra Wiśniewska-Kowalczyk's launch checklist, final pass for legal";
  await rename.pressSequentially(typed);
  await expect(rename).toHaveValue(typed.slice(0, 60));
  await rename.press("Enter");
  await expect(chatNames(page)).toHaveText([typed.slice(0, 60)]);
});

test("a row's actions menu holds Rename and Delete, and Delete asks first; the open chat's header has the same menu and renames on double-click", async ({ page, agent }) => {
  await openCanvas(page, agent);
  const first = await createChat(agent, { title: "First", createdAt: at(1) });
  const second = await createChat(agent, { title: "Second", createdAt: at(2) });
  const panel = await openRail(page);
  await expect(chatNames(page)).toHaveText(["Second", "First"]);

  await openActions(page, "First");
  const menu = page.getByRole("menu", { name: "First actions" });
  await expect(menu.getByRole("menuitem")).toHaveText(["Rename", "Delete"]);
  await menu.getByRole("menuitem", { name: "Rename" }).click();
  const rename = panel.getByRole("textbox", { name: "Rename chat" });
  await expect(rename).toBeFocused();
  await rename.fill("Renamed");
  await page.keyboard.press("Enter");
  await expect.poll(async () => (await engineChat(agent, first)).title).toBe("Renamed");
  await expect(chatNames(page)).toHaveText(["Renamed", "Second"]);

  await openActions(page, "Renamed");
  await page.getByRole("menu", { name: "Renamed actions" }).getByRole("menuitem", { name: "Delete" }).click();
  const confirm = page.getByRole("alertdialog", { name: "Delete this chat?" });
  await expect(confirm).toBeVisible();
  await confirm.getByRole("button", { name: "Delete chat" }).click();
  await expect(chatNames(page)).toHaveText(["Second"]);
  expect((await engineChat(agent, second)).title).toBe("Second");

  const chat = await openChat(page, "Second");
  await chat.getByRole("heading", { name: "Second" }).dblclick();
  await expect(chat.getByRole("textbox", { name: "Rename chat" })).toBeFocused();
  await chat.getByRole("textbox", { name: "Rename chat" }).fill("Kept");
  await page.keyboard.press("Enter");
  await expect(chat.getByRole("heading", { name: "Kept" })).toBeVisible();
  await expect.poll(async () => (await engineChat(agent, second)).title).toBe("Kept");

  await chat.getByRole("button", { name: "Kept actions" }).click();
  await expect(page.getByRole("menu", { name: "Kept actions" }).getByRole("menuitem")).toHaveText(["Rename", "Delete"]);
  await page.getByRole("menu", { name: "Kept actions" }).getByRole("menuitem", { name: "Delete" }).click();
  await confirm.getByRole("button", { name: "Delete chat" }).click();
  await expect(panel).toHaveAttribute("data-view", "list");
  await expect(tabs(page)).toHaveCount(0);
  await expect.poll(async () => (await engineChats(agent)).length).toBe(0);
});

test("Clear all chats deletes every idle chat of the project, the hidden ones too, after a confirmation that counts them, and keeps a running one", async ({ page, agent }) => {
  await openCanvas(page, agent);
  await putRecords(agent, artifactColumn([{ id: "shape:p1", title: "Alpha" }]));
  await createChat(agent, { title: "Older", createdAt: at(1) });
  await createChat(agent, { title: "About alpha", tags: ["shape:p1"], createdAt: at(2) });
  await createChat(agent, { title: "Loose", createdAt: at(3) });
  const running = await createChat(agent, { title: "Cleaner", createdAt: at(4), runtimeMode: "approval-required" });
  await sendThrough(agent, running, "clean the build please");
  await openCanvas(page, agent);
  const panel = await openRail(page);

  // The selection hides three of the chats; Clear all still counts and deletes the idle ones.
  await clickShape(page, "shape:p1");
  await expect(chatNames(page)).toHaveText(["About alpha"]);
  await panel.getByRole("button", { name: "Clear all chats" }).click();
  const confirm = page.getByRole("alertdialog", { name: "Clear all chats?" });
  await expect(confirm).toContainText("This deletes 3 chats for good. 1 running chat is kept and finishes its turn. What the agent changed on the canvas stays.");
  await confirm.getByRole("button", { name: "Cancel" }).click();
  await expect(confirm).toHaveCount(0);
  expect(await engineChats(agent)).toHaveLength(4);

  await panel.getByRole("button", { name: "Clear all chats" }).click();
  await confirm.getByRole("button", { name: "Delete 3 chats" }).click();
  await expect(tabs(page)).toHaveCount(0);
  await expect(page.locator("[data-slot='toast-title']").filter({ hasText: "Deleted 3 chats" })).toBeVisible();
  await expect(page.locator("[data-slot='toast-description']").filter({ hasText: "1 running chat was kept." })).toBeVisible();
  // The dialog's backdrop fades out over the canvas: wait for it before clicking there.
  await expect(page.locator("[data-slot='alert-dialog-backdrop']")).toHaveCount(0);
  // Shift-click takes the artifact out of the selection: with nothing selected the running chat shows.
  await clickShape(page, "shape:p1", ["Shift"]);
  await expect(chatNames(page)).toHaveText(["Cleaner"]);
  await expect.poll(async () => (await engineChats(agent)).map((chat) => chat.id)).toEqual([running]);
  // Only the running chat is left, so there is nothing idle to clear.
  const clear = panel.getByRole("button", { name: "Clear all chats" });
  await expect(clear).toBeDisabled();
  // Disabled, it still says why on hover, and a click does nothing.
  await clear.hover();
  await expect(page.locator("[data-slot='tooltip-popup']")).toHaveText("Every chat is still running");
  await clear.click({ force: true });
  await expect(confirm).toHaveCount(0);
});

test("a row tagged with an artifact offers Detach in its menu, and right-clicks in the panel never open the canvas menu", async ({ page, agent }) => {
  await openCanvas(page, agent);
  await putRecords(agent, artifactColumn([{ id: "shape:p1", title: "Alpha" }]));
  await createChat(agent, { title: "First", tags: ["shape:p1"], createdAt: at(1) });
  await openCanvas(page, agent);
  const panel = await openRail(page);
  const canvasMenu = page.getByRole("menuitem", { name: /Select all/ });

  await chatRow(page, "First").click({ button: "right" });
  await panel.getByRole("heading", { name: "Agent" }).click({ button: "right" });
  await expect(canvasMenu).toHaveCount(0);

  await openActions(page, "First");
  await expect(page.getByRole("menu", { name: "First actions" }).getByRole("menuitem")).toHaveText(["Rename", "Detach from Alpha", "Delete"]);
  await page.keyboard.press("Escape");

  const chat = await openChat(page, "First");
  await chat.getByTestId("transcript").click({ button: "right" });
  await chat.getByRole("heading", { name: "First" }).click({ button: "right" });
  await expect(canvasMenu).toHaveCount(0);
});

test("a row builds its actions on the first hover, and once the keyboard enters the list every row has them in both directions", async ({ page, agent }) => {
  await openCanvas(page, agent);
  await createChat(agent, { title: "Alpha", createdAt: at(1) });
  await createChat(agent, { title: "Beta", createdAt: at(2) });
  await createChat(agent, { title: "Gamma", createdAt: at(3) });
  await openCanvas(page, agent);
  await openRail(page);
  await expect(chatNames(page)).toHaveCount(3);
  const [top, middle, last] = await chatNames(page).allTextContents();
  await expect(actions(page, top!)).toHaveCount(0);
  await expect(actions(page, middle!)).toHaveCount(0);
  await expect(actions(page, last!)).toHaveCount(1);

  await chatRow(page, top!).hover();
  await expect(actions(page, top!)).toBeVisible();
  await expect(actions(page, middle!)).toHaveCount(0);
  await actions(page, top!).click();
  await expect(page.getByRole("menu", { name: `${top} actions` }).getByRole("menuitem")).toHaveText(["Rename", "Delete"]);
  await page.keyboard.press("Escape");

  await chatRow(page, middle!).focus();
  await page.keyboard.press("Tab");
  await expect(actions(page, middle!)).toBeFocused();
  await expect(actions(page, middle!)).toBeVisible();

  await actions(page, last!).focus();
  await page.keyboard.press("Shift+Tab");
  await expect(chatRow(page, last!)).toBeFocused();
  await page.keyboard.press("Shift+Tab");
  await expect(actions(page, middle!)).toBeFocused();
  await page.keyboard.press("Shift+Tab");
  await expect(chatRow(page, middle!)).toBeFocused();
  await page.keyboard.press("Shift+Tab");
  await expect(actions(page, top!)).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(page.getByRole("menu", { name: `${top} actions` })).toBeVisible();
});
