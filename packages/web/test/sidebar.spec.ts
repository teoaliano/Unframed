import { openCanvas } from "./canvas.ts";
import { clickShape } from "./generation.ts";
import { putRecords } from "./media.ts";
import { agentChromeButton, artifactColumn, chatList, chatRow, createChat, expect, openedChat, openNewChat, openRail, promptBox, rpcOf, say, sidebarPanel, tabs, test } from "./agent.ts";

const setLayout = async (engine: Parameters<typeof rpcOf>[0], value: "panel" | "composer" | "window") => {
  await (await rpcOf(engine)).call("preferences.set", { key: "agent.chatLayout", value });
};

test("the sidebar's column holds Agent, Library and Design system, the bottom toolbar no longer does, and an icon opens and closes its panel", async ({ page, agent }) => {
  await openCanvas(page, agent);
  const sidebar = page.getByTestId("sidebar");
  await expect(sidebar.getByRole("button")).toHaveText(["", "", ""]);
  for (const name of ["Agent", "Library", "Design system"]) await expect(sidebar.getByRole("button", { name })).toBeVisible();
  for (const name of ["Agent", "Library", "Kit"]) await expect(page.getByTestId("bottom-toolbar").getByRole("button", { name, exact: true })).toHaveCount(0);
  const column = (await sidebar.boundingBox())!;
  expect(column.x).toBe(0);
  expect(column.y).toBe(36);
  expect(column.width).toBe(48);

  await expect(sidebarPanel(page)).toHaveAttribute("data-state", "closed");
  await agentChromeButton(page).click();
  await expect(sidebarPanel(page)).toHaveAttribute("data-state", "open");
  await expect(agentChromeButton(page)).toHaveAttribute("aria-pressed", "true");
  await expect(sidebarPanel(page).getByText("No chats yet. New chat starts one.", { exact: true })).toBeVisible();
  await agentChromeButton(page).click();
  await expect(sidebarPanel(page)).toHaveAttribute("data-state", "closed");
});

test("in the side panel layout a chat opens over the list, Back returns to the list, and the list shows every chat with the newest first", async ({ page, agent }) => {
  await openCanvas(page, agent);
  const chat = await openNewChat(page);
  await say(chat, "what is on the board?");
  await expect(chat.locator("[data-role='assistant']")).toContainText("Three shapes: motion m1");
  await expect(chat.getByRole("heading", { level: 2 })).toHaveText("What is on the board");

  await chat.getByRole("button", { name: "Back to chats" }).click();
  await expect(chatList(page)).toBeVisible();
  await expect(tabs(page)).toHaveText([/What is on the board/]);
  await createChat(agent, { title: "Logo lockup" });
  await expect(tabs(page)).toHaveCount(2);
  await expect(chatList(page).getByRole("region", { name: "Today" })).toBeVisible();

  await chatRow(page, "What is on the board").click();
  await expect(openedChat(page).getByRole("heading", { level: 2 })).toHaveText("What is on the board");
  await expect(openedChat(page).locator("[data-role='user']")).toHaveCount(1);
  await page.keyboard.press("Escape");
  await expect(chatList(page)).toBeVisible();
});

test("with artifacts selected the list shows only their chats, behind a switch that is on by default and on again when the selection changes", async ({ page, agent }) => {
  await openCanvas(page, agent);
  await putRecords(agent, artifactColumn([{ id: "shape:p1", title: "Alpha" }, { id: "shape:p2", title: "Beta" }]));
  await createChat(agent, { title: "About alpha", tags: ["shape:p1"] });
  await createChat(agent, { title: "About beta", tags: ["shape:p2"] });
  await createChat(agent, { title: "Loose" });
  await openCanvas(page, agent);
  const panel = await openRail(page);
  await expect(tabs(page)).toHaveCount(3);
  const only = panel.getByRole("switch");
  await expect(only).toHaveCount(0);

  await clickShape(page, "shape:p1");
  await expect(only).toBeChecked();
  await expect(panel.getByText("Only chats on the selected artifact", { exact: true })).toBeVisible();
  await expect(tabs(page)).toHaveText([/About alpha/]);
  await only.click();
  await expect(tabs(page)).toHaveCount(3);

  await clickShape(page, "shape:p2");
  await expect(only).toBeChecked();
  await expect(tabs(page)).toHaveText([/About beta/]);
});

test("in the floating window layout, choosing a chat closes the list and opens it on the canvas; the Agent icon brings the list back", async ({ page, agent }) => {
  await setLayout(agent, "window");
  await createChat(agent, { title: "Brick mosaic" });
  await openCanvas(page, agent);
  await openRail(page);
  await chatRow(page, "Brick mosaic").click();
  await expect(sidebarPanel(page)).toHaveAttribute("data-state", "closed");
  const chat = openedChat(page);
  await expect(chat).toHaveAttribute("data-layout", "window");
  await expect(chat.getByRole("heading", { level: 2 })).toHaveText("Brick mosaic");

  await agentChromeButton(page).click();
  await expect(sidebarPanel(page)).toHaveAttribute("data-state", "open");
  await expect(chatRow(page, "Brick mosaic")).toHaveAttribute("aria-current", "true");
  await expect(chat).toBeVisible();
  await chat.getByRole("button", { name: "Close" }).click();
  await expect(chat).toHaveCount(0);
});

test("in the floating composer layout there is no composer until a chat is chosen; choosing one closes the list and opens it expanded", async ({ page, agent }) => {
  await setLayout(agent, "composer");
  await createChat(agent, { title: "Solid Glow" });
  await openCanvas(page, agent);
  await expect(page.getByTestId("agent-floating-composer")).toHaveCount(0);

  await openRail(page);
  await chatRow(page, "Solid Glow").click();
  await expect(sidebarPanel(page)).toHaveAttribute("data-state", "closed");
  await expect(page.getByTestId("agent-conversation")).toHaveAttribute("data-state", "open");
  await expect(promptBox(page.getByTestId("agent-floating-composer"))).toBeVisible();

  await page.getByTestId("agent-conversation").getByRole("button", { name: "Hide conversation" }).click();
  await expect(page.getByTestId("agent-conversation")).toHaveAttribute("data-state", "closed");
  await expect(page.getByTestId("agent-floating-composer")).toBeVisible();
  await page.getByTestId("agent-floating-composer").getByRole("button", { name: "Show conversation" }).click();
  await expect(page.getByTestId("agent-conversation")).toHaveAttribute("data-state", "open");
  await page.getByTestId("agent-conversation").getByRole("button", { name: "Close" }).click();
  await expect(page.getByTestId("agent-floating-composer")).toHaveCount(0);
});
