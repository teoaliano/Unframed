import { emptyCanvasPoint, openCanvas } from "./canvas.ts";
import { clickShape } from "./generation.ts";
import { putRecords } from "./media.ts";
import { artifactColumn, chatList, chatNames, chatRow, createChat, engineChat, expect, openRail, tabs, test } from "./agent.ts";

const at = (day: number) => `2026-09-${String(day).padStart(2, "0")}T10:00:00.000Z`;

test("selecting artifacts narrows the list to the chats tagged with any of them, with its empty copy and Show all chats, and the open chat stays highlighted", async ({ page, agent }) => {
  await openCanvas(page, agent);
  await putRecords(
    agent,
    artifactColumn([
      { id: "shape:p1", title: "Alpha" },
      { id: "shape:p2", title: "Beta" },
      { id: "shape:p3", title: "Gamma" },
      { id: "shape:p4", title: "Delta" },
    ]),
  );
  await createChat(agent, { title: "About alpha", tags: ["shape:p1"], createdAt: at(1) });
  await createChat(agent, { title: "About beta", tags: ["shape:p2"], createdAt: at(2) });
  await createChat(agent, { title: "About both", tags: ["shape:p1", "shape:p2"], createdAt: at(3) });
  await createChat(agent, { title: "Loose", createdAt: at(4) });
  // Opened again, the view fits the new shapes too.
  await openCanvas(page, agent);
  const panel = await openRail(page);
  await expect(chatNames(page)).toHaveText(["Loose", "About both", "About beta", "About alpha"]);
  await expect(panel.getByRole("switch")).toHaveCount(0);

  // Open a chat and go back: its row stays highlighted while the selection narrows the list.
  await chatRow(page, "About beta").click();
  await panel.getByRole("button", { name: "Back to chats" }).click();
  await expect(chatRow(page, "About beta")).toHaveAttribute("aria-current", "true");
  await clickShape(page, "shape:p1");
  await expect(panel.getByRole("switch", { name: "Only chats on the selected artifact" })).toBeChecked();
  await expect(chatNames(page)).toHaveText(["About both", "About alpha"]);

  // Any of the selected artifacts: two selected show the chats about either.
  await clickShape(page, "shape:p2", ["Shift"]);
  await expect(panel.getByRole("switch", { name: "Only chats on the selected artifacts" })).toBeChecked();
  await expect(chatNames(page)).toHaveText(["About both", "About beta", "About alpha"]);
  await expect(chatRow(page, "About beta")).toHaveAttribute("aria-current", "true");

  // Two artifacts nobody has talked about: the list says a new chat starts on them.
  await clickShape(page, "shape:p3");
  await clickShape(page, "shape:p4", ["Shift"]);
  await expect(tabs(page)).toHaveCount(0);
  await expect(chatList(page).getByText("No chats on the selected artifacts yet. A new chat starts on it.", { exact: true })).toBeVisible();

  // Exactly one, then Show all chats turns the filter off; the next selection change turns it on again.
  await clickShape(page, "shape:p3");
  await expect(tabs(page)).toHaveCount(0);
  await expect(chatList(page).getByText("No chats on the selected artifact yet. A new chat starts on it.", { exact: true })).toBeVisible();
  await chatList(page).getByRole("button", { name: "Show all chats" }).click();
  await expect(panel.getByRole("switch")).not.toBeChecked();
  await expect(chatNames(page)).toHaveText(["Loose", "About both", "About beta", "About alpha"]);
  await clickShape(page, "shape:p4");
  await expect(panel.getByRole("switch")).toBeChecked();
  await expect(tabs(page)).toHaveCount(0);
  await panel.getByRole("switch").click();
  await expect(chatNames(page)).toHaveText(["Loose", "About both", "About beta", "About alpha"]);

  // Nothing selected shows every chat again, with no switch.
  const empty = await emptyCanvasPoint(page);
  await page.mouse.click(empty.x - 300, empty.y);
  await expect(panel.getByRole("switch")).toHaveCount(0);
  await expect(chatNames(page)).toHaveText(["Loose", "About both", "About beta", "About alpha"]);
});

test("Detach unlinks one artifact from a chat, picked from a submenu when there are several, and the row leaves the filter for it", async ({ page, agent }) => {
  await openCanvas(page, agent);
  await putRecords(
    agent,
    artifactColumn([
      { id: "shape:p1", title: "Alpha" },
      { id: "shape:m1", kind: "motion", title: "Beta" },
    ]),
  );
  const alpha = await createChat(agent, { title: "About alpha", tags: ["shape:p1"], createdAt: at(1) });
  const both = await createChat(agent, { title: "About both", tags: ["shape:p1", "shape:m1"], createdAt: at(2) });
  await createChat(agent, { title: "Loose", createdAt: at(3) });
  await openCanvas(page, agent);
  await openRail(page);
  await clickShape(page, "shape:p1");
  await expect(chatNames(page)).toHaveText(["About both", "About alpha"]);

  // Linked to two artifacts: Detach from opens a submenu naming them.
  await chatRow(page, "About both").hover();
  await chatList(page).getByRole("button", { name: "About both actions" }).click();
  const menu = page.getByRole("menu", { name: "About both actions" });
  await expect(menu.getByRole("menuitem")).toHaveText(["Rename", "Detach from", "Delete"]);
  await menu.getByRole("menuitem", { name: "Detach from" }).click();
  const pick = page.getByRole("menu", { name: "Detach from" });
  await expect(pick.getByRole("menuitem")).toHaveText(["Alpha", "Beta"]);
  await pick.getByRole("menuitem", { name: "Alpha" }).click();
  await expect(chatNames(page)).toHaveText(["About alpha"]);
  await expect.poll(async () => (await engineChat(agent, both)).tags).toEqual(["shape:m1"]);

  // Linked to one: a single item names it.
  await chatRow(page, "About alpha").hover();
  await chatList(page).getByRole("button", { name: "About alpha actions" }).click();
  await page.getByRole("menu", { name: "About alpha actions" }).getByRole("menuitem", { name: "Detach from Alpha" }).click();
  await expect(tabs(page)).toHaveCount(0);
  await expect.poll(async () => (await engineChat(agent, alpha)).tags).toEqual([]);

  // Detach removes a link, not a chat: the motion still finds the chat it stays linked to.
  await clickShape(page, "shape:m1");
  await expect(chatNames(page)).toHaveText(["About both"]);
});

test("Detach works from the keyboard, says what it did in a toast whose Undo links the artifact again, and a long title is cut to the menu's width", async ({ page, agent }) => {
  const long = "A very long landing page title for the autumn campaign hero and gallery section";
  await openCanvas(page, agent);
  await putRecords(
    agent,
    artifactColumn([
      { id: "shape:p1", title: "Alpha" },
      { id: "shape:m1", kind: "motion", title: "Beta" },
      { id: "shape:p2", title: long },
    ]),
  );
  const both = await createChat(agent, { title: "About both", tags: ["shape:p1", "shape:m1"], createdAt: at(1) });
  await createChat(agent, { title: "Long one", tags: ["shape:p2"], createdAt: at(2) });
  await openCanvas(page, agent);
  await openRail(page);
  await expect(chatNames(page)).toHaveText(["Long one", "About both"]);

  // The menu keeps its width; the title is cut with an ellipsis and shown whole on hover.
  await chatRow(page, "Long one").hover();
  await chatList(page).getByRole("button", { name: "Long one actions" }).click();
  const longMenu = page.getByRole("menu", { name: "Long one actions" });
  const item = longMenu.getByRole("menuitem", { name: `Detach from ${long}` });
  await expect(item).toBeVisible();
  expect((await longMenu.boundingBox())!.width).toBeLessThanOrEqual(260);
  await item.hover();
  await expect(page.locator("[data-slot='tooltip-popup']")).toHaveText(long);
  await page.keyboard.press("Escape");
  await expect(longMenu).toHaveCount(0);

  // Keyboard: Enter on the row's actions opens the menu, ArrowRight on Detach from moves focus into the submenu, and Enter there detaches.
  await chatRow(page, "About both").focus();
  await page.keyboard.press("Tab");
  await expect(chatList(page).getByRole("button", { name: "About both actions" })).toBeFocused();
  await page.keyboard.press("Enter");
  const menu = page.getByRole("menu", { name: "About both actions" });
  await expect(menu).toBeVisible();
  await expect(menu.getByRole("menuitem", { name: "Rename" })).toBeFocused();
  await page.keyboard.press("ArrowDown");
  await expect(menu.getByRole("menuitem", { name: "Detach from" })).toBeFocused();
  await page.keyboard.press("ArrowRight");
  const alpha = page.getByRole("menu", { name: "Detach from" }).getByRole("menuitem", { name: "Alpha" });
  await expect(alpha).toBeFocused();
  await page.keyboard.press("Enter");
  await expect.poll(async () => (await engineChat(agent, both)).tags).toEqual(["shape:m1"]);

  // The toast says what was detached; Undo puts the link back.
  const toast = page.locator("[data-slot='toast-title']").filter({ hasText: "Detached from Alpha" });
  await expect(toast).toBeVisible();
  await page.locator("[data-slot='toast-action']").filter({ hasText: "Undo" }).click();
  await expect.poll(async () => (await engineChat(agent, both)).tags).toEqual(["shape:m1", "shape:p1"]);
  await expect(toast).toHaveCount(0);
});
