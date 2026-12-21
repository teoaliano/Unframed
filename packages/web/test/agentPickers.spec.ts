import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Locator, Page } from "@playwright/test";
import type { TestEngine } from "../../engine/test/engineProcess.ts";
import { openCanvas } from "./canvas.ts";
import { chatTitle, chosenControl, createChat, enablePlanMode, engineChat, expect, onlyChat, openChat, openedChat, openNewChat, openRail, promptBox, say, sendThrough, startAgentEngine, startProvidersEngine, tabs } from "./agent.ts";
import { test as base } from "./fixtures.ts";
import { expectToken } from "./kit.ts";
import { platformOf } from "./platform.ts";
import { closeSettings, openSettings, showSection } from "./settings.ts";

/** An engine whose providers are signed-in fakes, torn down with its folder. */
const test = base.extend<{ providers: TestEngine }>({
  providers: async ({}, use) => {
    const dir = await mkdtemp(join(tmpdir(), "unframed-providers-"));
    const engine = await startProvidersEngine(dir);
    await use(engine);
    await engine.dispose();
    await rm(dir, { recursive: true, force: true });
  },
});

const clear = async (page: Page) => {
  await page.keyboard.press("ControlOrMeta+a");
  await page.keyboard.press("Backspace");
};

const commands = (page: Page) => page.getByRole("listbox", { name: "Commands" });

/** Opens a new chat once the providers have been checked and Claude is the draft's provider. */
const railReady = async (page: Page, engine: TestEngine): Promise<Locator> => {
  await openCanvas(page, engine);
  const panel = await openNewChat(page);
  await expect(panel.getByTestId("model-picker")).toHaveText("Opus 5.5", { timeout: 20_000 });
  return panel;
};

test("/ offers the built-ins, the provider's commands and its skills; each does what it says", async ({ page, providers }) => {
  const panel = await railReady(page, providers);
  const box = promptBox(panel);
  await box.click();

  // Plan mode is off unless set, as in t3code: no /plan or /default.
  await box.pressSequentially("/");
  await expect(commands(page).getByRole("option")).toHaveText([
    "/modelSwitch response model for this chat",
    "/compactSummarise the conversation so far to free up context.",
    "/reviewReview the code",
    "/skill:brandApply the house brandClaude",
  ]);
  await page.keyboard.press("Escape");
  await box.clear();
  await enablePlanMode(providers);
  await box.pressSequentially("/");
  await expect(commands(page).getByRole("option")).toHaveText([
    "/modelSwitch response model for this chat",
    "/planSwitch this chat into plan mode",
    "/defaultSwitch this chat back to normal build mode",
    "/compactSummarise the conversation so far to free up context.",
    "/reviewReview the code",
    "/skill:brandApply the house brandClaude",
  ]);

  // /plan and /default switch the mode, and leave nothing in the box.
  await box.pressSequentially("pla");
  await expect(commands(page).getByRole("option").first()).toHaveText(/^\/plan/);
  await page.keyboard.press("Enter");
  await expect(box).toHaveText("");
  expect(await chosenControl(panel, "Mode")).toBe("Plan");
  await box.click();
  await box.pressSequentially("/default");
  await page.keyboard.press("Tab");
  expect(await chosenControl(panel, "Mode")).toBe("Build");

  // /model opens the model picker.
  await box.pressSequentially("/model");
  await page.keyboard.press("Enter");
  await expect(page.getByRole("dialog", { name: "Models" })).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page.getByRole("dialog", { name: "Models" })).toHaveCount(0);

  // A provider command inserts itself.
  await box.click();
  await clear(page);
  await box.pressSequentially("/rev");
  await page.keyboard.press("Enter");
  await expect(box).toHaveText("/review ");

  // /compact is offered only as the whole draft.
  await clear(page);
  await box.pressSequentially("/comp");
  await expect(commands(page).getByRole("option")).toHaveText([/^\/compact/]);
  await clear(page);

  // A skill inserts $<name>, from / or from $.
  await box.pressSequentially("/skill:br");
  await page.keyboard.press("Enter");
  await expect(box.locator("[data-agent-chip='skill']")).toHaveText("$brand");
  await clear(page);
  await box.pressSequentially("$");
  await expect(page.getByRole("listbox", { name: "Skills" }).getByRole("option")).toHaveText(["$brandApply the house brandClaude"]);
  await page.keyboard.press("Enter");
  await expect(box.locator("[data-agent-chip='skill']")).toHaveText("$brand");
  await clear(page);

  await box.pressSequentially("tidy this with /");
  await expect(commands(page).getByRole("option")).toHaveText(["/modelSwitch response model for this chat", "/skill:brandApply the house brandClaude"]);
  await box.pressSequentially("br");
  await page.keyboard.press("Enter");
  await expect(box.locator("[data-agent-chip='skill']")).toHaveText("$brand");
  await clear(page);
  await box.pressSequentially("read /src/a");
  await expect(commands(page)).toHaveCount(0);
  await clear(page);

  // Nothing matches.
  await box.pressSequentially("/zzzz");
  await expect(commands(page).getByText("No matching command.", { exact: true })).toBeVisible();
  await clear(page);
  await box.pressSequentially("$zzzz");
  await expect(page.getByRole("listbox", { name: "Skills" }).getByText("No skills found. Try / to browse provider commands.", { exact: true })).toBeVisible();
});

const models = (page: Page) => page.getByRole("dialog", { name: "Models" });

test("the model picker: provider tabs with logos, search, the Legacy section, and a pick updates the chat", async ({ page, providers }) => {
  const panel = await railReady(page, providers);
  const trigger = panel.getByTestId("model-picker");
  await expect(trigger.locator("[data-logo='claude']")).toHaveCount(1);
  await trigger.click();
  const popup = models(page);
  await expect(popup.getByRole("tab")).toHaveText(["Claude", "Codex"]);
  await expect(popup.getByRole("tab", { name: "Claude" }).locator("[data-logo='claude']")).toHaveCount(1);
  await expect(popup.getByRole("tab", { name: "Codex" }).locator("[data-logo='codex']")).toHaveCount(1);
  const rows = popup.getByRole("listbox").getByTestId("model-name");
  await expect(rows).toHaveText(["Opus 5.5", "Sonnet 5", "Fable 5.1", "Haiku 4.5"]);
  const legacy = popup.getByRole("button", { name: /Legacy models/ });
  await expect(legacy).toHaveText("Legacy models7 models");
  await expect(legacy).toHaveAttribute("aria-expanded", "false");
  await legacy.click();
  await expect(legacy).toHaveAttribute("aria-expanded", "true");
  await expect(rows).toHaveText(["Opus 5.5", "Sonnet 5", "Fable 5.1", "Haiku 4.5", "Fable 5", "Opus 5", "Opus 4.8", "Opus 4.7", "Opus 4.6", "Opus 4.5", "Sonnet 4.6"]);

  const search = popup.getByRole("textbox", { name: "Search models" });
  await expect(search).toHaveAttribute("placeholder", "Search models...");
  await search.fill("opus 4");
  await expect(rows).toHaveText(["Opus 4.8", "Opus 4.7", "Opus 4.6", "Opus 4.5"]);
  await search.fill("nothing like it");
  await expect(popup.getByText("No models found", { exact: true })).toBeVisible();
  await search.fill("");

  // Arrow keys and Enter pick on the Codex tab; the draft's model follows.
  await popup.getByRole("tab", { name: "Codex" }).click();
  await expect(rows).toHaveText(["GPT-6", "GPT-5.5 Codex"]);
  await search.focus();
  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("Enter");
  await expect(popup).toHaveCount(0);
  await expect(trigger).toHaveText("GPT-5.5 Codex");
  await expect(trigger.locator("[data-logo='codex']")).toHaveCount(1);

  // On a chat, a pick updates the chat, and the other provider's tab stays shut.
  const chatId = await createChat(providers, { title: "Existing" });
  await openChat(page, "Existing");
  await expect(chatTitle(panel)).toHaveText("Existing");
  await expect(trigger).toHaveText("Opus 5.5");
  await trigger.click();
  await expect(popup.getByRole("tab", { name: "Codex" })).toHaveAttribute("aria-disabled", "true");
  await popup.getByRole("tab", { name: "Codex" }).hover();
  await expect(page.getByText("A chat stays on the provider it started on. Start a new chat to use Codex.", { exact: true })).toBeVisible();
  await popup.getByRole("option", { name: /Sonnet 5/ }).click();
  await expect(trigger).toHaveText("Sonnet 5");
  await expect.poll(async () => (await engineChat(providers, chatId)).modelSelection).toEqual({ provider: "claude", model: "claude-sonnet-5", traits: { effort: "high" } });
});

test("picker keys, as t3code binds them: Cmd+Shift+M toggles the model picker, Cmd+1 to Cmd+9 pick, Cmd+Shift+Arrow switches provider, ArrowLeft goes to the tabs; Cmd+Shift+E opens the traits", async ({ page, providers }) => {
  const panel = await railReady(page, providers);
  const box = promptBox(panel);
  const trigger = panel.getByTestId("model-picker");
  const popup = models(page);
  const rows = popup.getByRole("listbox").getByTestId("model-name");
  const { mac } = await platformOf(page);
  await box.click();
  await page.keyboard.press("ControlOrMeta+Shift+M");
  await expect(popup).toBeVisible();
  // The first nine rows show their chord.
  await expect(popup.getByRole("option").locator("kbd")).toHaveText(["1", "2", "3", "4"].map((n) => (mac ? `⌘${n}` : `Ctrl+${n}`)));
  await page.keyboard.press("ControlOrMeta+Shift+M");
  await expect(popup).toHaveCount(0);

  await box.click();
  await page.keyboard.press("ControlOrMeta+Shift+M");
  await page.keyboard.press("ControlOrMeta+2");
  await expect(popup).toHaveCount(0);
  await expect(trigger).toHaveText("Sonnet 5");

  await box.click();
  await page.keyboard.press("ControlOrMeta+Shift+M");
  const search = popup.getByRole("textbox", { name: "Search models" });
  await search.fill("son");
  await page.keyboard.press("ControlOrMeta+Shift+ArrowDown");
  await expect(popup.getByRole("tab", { name: "Codex" })).toHaveAttribute("aria-selected", "true");
  await expect(search).toHaveValue("");
  await expect(rows).toHaveText(["GPT-6", "GPT-5.5 Codex"]);
  await page.keyboard.press("ControlOrMeta+Shift+ArrowDown");
  await expect(popup.getByRole("tab", { name: "Claude" })).toHaveAttribute("aria-selected", "true");
  await page.keyboard.press("ControlOrMeta+Shift+ArrowUp");
  await expect(popup.getByRole("tab", { name: "Codex" })).toHaveAttribute("aria-selected", "true");

  // ArrowLeft in an empty search goes to the provider tabs; ArrowRight comes back.
  await search.focus();
  await page.keyboard.press("ArrowLeft");
  await expect(popup.getByRole("tab", { name: "Codex" })).toBeFocused();
  await page.keyboard.press("ArrowRight");
  await expect(search).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(popup).toHaveCount(0);

  await box.click();
  await page.keyboard.press("ControlOrMeta+Shift+E");
  await expect(page.getByRole("dialog", { name: "Traits" })).toBeVisible();
});

test("the model and traits are locked while a turn runs", async ({ page }) => {
  const agent = await startAgentEngine();
  try {
    await openCanvas(page, agent);
    const chatId = await createChat(agent, { runtimeMode: "approval-required" });
    await sendThrough(agent, chatId, "clean the build now");
    await openRail(page);
    // The turn runs until it asks for approval, so the row reads running, then waiting.
    await expect(tabs(page).first().getByTestId("chat-status")).toHaveAttribute("data-status", /^(running|waiting)$/);
    await tabs(page).first().click();
    const panel = openedChat(page);
    await expect(panel.getByTestId("model-picker")).toBeDisabled();
    await expect(panel.getByTestId("traits-picker")).toHaveCount(0);
  } finally {
    await agent.dispose();
  }
});

test("the traits picker offers only what the model declares as plain choices, names the choice, and a new model drops the rest", async ({ page, providers }) => {
  const panel = await railReady(page, providers);
  const traits = panel.getByTestId("traits-picker");
  await expect(traits).toHaveText("High");
  await traits.click();
  const popup = page.getByRole("dialog", { name: "Traits" });
  await expect(popup.getByRole("radiogroup")).toHaveCount(3);
  await expect(popup.getByRole("radiogroup", { name: "Reasoning" }).getByRole("radio")).toHaveText(["Low", "Medium", "High", "Extra high", "Max"]);
  await expect(popup.getByText("Reasoning", { exact: true })).toHaveCount(0);
  await popup.getByRole("radiogroup", { name: "Reasoning" }).getByRole("radio", { name: /^Max/ }).click();
  await popup.getByRole("radiogroup", { name: "Thinking" }).getByRole("radio", { name: "On" }).click();
  await popup.getByRole("radiogroup", { name: "Fast mode" }).getByRole("radio", { name: "On" }).click();
  await expect(traits).toHaveText("Max · Thinking");
  await expect(traits.getByLabel("Fast mode")).toBeVisible();
  await page.keyboard.press("Escape");

  // Sonnet 5 declares three efforts and neither thinking nor fast mode: every trait it does not declare goes.
  await panel.getByTestId("model-picker").click();
  await page.getByRole("dialog", { name: "Models" }).getByRole("option", { name: /Sonnet 5/ }).click();
  await expect(traits).toHaveText("High");
  await traits.click();
  await expect(popup.getByRole("radiogroup")).toHaveCount(1);
  await expect(popup.getByRole("radiogroup", { name: "Reasoning" }).getByRole("radio")).toHaveText(["Low", "Medium", "High"]);
  await page.keyboard.press("Escape");

  // Codex reports its model's default effort, named on the trigger.
  await panel.getByTestId("model-picker").click();
  const models = page.getByRole("dialog", { name: "Models" });
  await models.getByRole("tab", { name: "Codex" }).click();
  await models.getByRole("option", { name: /GPT-6/ }).click();
  await expect(traits).toHaveText("High");
  await traits.click();
  await expect(popup.getByRole("radiogroup", { name: "Reasoning" }).getByRole("radio")).toHaveText(["High"]);
});

test("a new chat starts on the model and reasoning chosen in Settings for its provider, and the composer always names its reasoning", async ({ page, providers }) => {
  const panel = await railReady(page, providers);
  await expect(panel.getByTestId("traits-picker")).toHaveText("High");

  const dialog = await openSettings(page);
  await showSection(dialog, "Agents");
  const claude = dialog.getByRole("group", { name: "Claude defaults" });
  await expect(claude.getByRole("combobox", { name: "Default model" })).toHaveText("Opus 5.5");
  await expect(claude.getByRole("combobox", { name: "Default reasoning" })).toHaveText("High");
  await claude.getByRole("combobox", { name: "Default model" }).click();
  await page.getByRole("option", { name: /Sonnet 5/ }).click();
  await claude.getByRole("combobox", { name: "Default reasoning" }).click();
  await expect(page.getByRole("option")).toHaveText(["Low", "Medium", "High"]);
  await page.getByRole("option", { name: "Medium" }).click();
  await expect(dialog.getByRole("group", { name: "Codex defaults" }).getByRole("combobox", { name: "Default reasoning" })).toHaveText("High");
  await closeSettings(page);

  await expect(panel.getByTestId("model-picker")).toHaveText("Sonnet 5");
  await expect(panel.getByTestId("traits-picker")).toHaveText("Medium");
  await say(panel, "tidy the board");
  const chat = await onlyChat(providers);
  expect(chat.modelSelection).toEqual({ provider: "claude", model: "claude-sonnet-5", traits: { effort: "medium" } });
});

test("the access mode in More composer controls: four modes with what each does, Full access by default, and a change mid-turn", async ({ page }) => {
  const agent = await startAgentEngine();
  try {
    await openCanvas(page, agent);
    const panel = await openNewChat(page);
    expect(await chosenControl(panel, "Access")).toMatch(/^Full access/);
    await panel.getByRole("button", { name: "More composer controls" }).click();
    const access = page.getByRole("menu").getByRole("group").filter({ hasText: "Access" }).getByRole("menuitemradio");
    await expect(access).toHaveText([
      "SupervisedAsk before commands and file changes.",
      "Auto-accept editsAuto-approve edits, ask before other actions.",
      "AutoSupported providers approve routine actions; others still ask.",
      "Full accessAllow commands and edits without prompts.",
    ]);
    for (let index = 0; index < 4; index++) await expect(access.nth(index).locator("svg").first()).toBeVisible();
    await access.filter({ hasText: "Supervised" }).click();
    expect(await chosenControl(panel, "Access")).toMatch(/^Supervised/);

    // The new chat starts in Supervised, and parks on its approval.
    await say(panel, "clean the build please");
    const chat = await onlyChat(agent, (current) => current.latestTurn?.state === "running");
    expect(chat.runtimeMode).toBe("approval-required");
    await expect(panel.locator("header").getByTestId("chat-status")).toHaveAttribute("data-status", "running");

    // Mid-turn the mode still changes: Cmd+Shift+A from the box opens the menu.
    await promptBox(panel).click();
    await page.keyboard.press("ControlOrMeta+Shift+a");
    await page.getByRole("menuitemradio").filter({ hasText: "Auto-accept edits" }).click();
    await expect.poll(async () => (await engineChat(agent, chat.id)).runtimeMode).toBe("auto-accept-edits");
    expect((await engineChat(agent, chat.id)).latestTurn?.state).toBe("running");
  } finally {
    await agent.dispose();
  }
});

test("with plan mode on, the More menu offers Build and Plan, Shift+Tab flips it, and the chat follows", async ({ page }) => {
  const agent = await startAgentEngine();
  try {
    await enablePlanMode(agent);
    await openCanvas(page, agent);
    const chatId = await createChat(agent, { title: "Planning" });
    const panel = await openChat(page, "Planning");
    expect(await chosenControl(panel, "Mode")).toBe("Build");
    await panel.getByRole("button", { name: "More composer controls" }).click();
    await page.getByRole("menuitemradio", { name: "Plan" }).click();
    await expect.poll(async () => (await engineChat(agent, chatId)).interactionMode).toBe("plan");
    expect(await chosenControl(panel, "Mode")).toBe("Plan");

    await promptBox(panel).click();
    await page.keyboard.press("Shift+Tab");
    await expect.poll(async () => (await engineChat(agent, chatId)).interactionMode).toBe("default");
    expect(await chosenControl(panel, "Mode")).toBe("Build");
  } finally {
    await agent.dispose();
  }
});

test("the context window meter fills to the scripted usage, turns red above 90 %, and its popover offers Compact context", async ({ page }) => {
  const scripts = await mkdtemp(join(tmpdir(), "unframed-scripts-"));
  await writeFile(
    join(scripts, "usage.json"),
    JSON.stringify({
      when: "how full",
      turns: [
        { text: "Plenty left.", usage: { usedTokens: 50_000, maxTokens: 200_000, totalProcessedTokens: 420_000 } },
        { text: "Nearly full.", usage: { usedTokens: 185_000, maxTokens: 200_000 } },
        { text: "Compacted." },
      ],
    }),
  );
  const agent = await startAgentEngine({ script: scripts });
  try {
    await openCanvas(page, agent);
    const panel = await openNewChat(page);
    await expect(panel.getByTestId("context-meter")).toHaveCount(0);
    await say(panel, "how full is the context?");
    const meter = panel.getByTestId("context-meter");
    await expect(meter).toHaveAttribute("aria-label", "Context window 25% used");
    await expect(meter).not.toHaveAttribute("data-overloaded");
    await expect(meter).toHaveAttribute("data-slot", "popover-trigger");
    await expectToken(meter.getByTestId("context-ring"), "stroke", "--context-meter-fill");
    await meter.hover();
    const popup = page.getByRole("dialog", { name: "Context Window" });
    await expect(popup.getByText("Context Window", { exact: true })).toBeVisible();
    await expect(popup.getByTestId("context-numbers")).toHaveText("25% · 50k/200k");
    await expect(popup.getByRole("progressbar", { name: "Context window usage" })).toHaveAttribute("aria-valuenow", "25");
    await expect(popup.getByText("Total processed")).toBeVisible();
    await expect(popup.getByText("420k", { exact: true })).toBeVisible();
    await expect(popup.getByText("Context compacts automatically when needed.", { exact: true })).toBeVisible();
    await page.mouse.move(5, 5);

    await say(panel, "and now?");
    await expect(meter).toHaveAttribute("aria-label", "Context window 93% used");
    await expect(meter).toHaveAttribute("data-overloaded", "");
    await expectToken(meter.getByTestId("context-ring"), "stroke", "--context-meter-overloaded-fill");
    await meter.hover();
    await popup.getByRole("button", { name: "Compact context" }).click();
    await expect(panel.locator("[data-role='user'] [data-testid='message-text']").last()).toHaveText("/compact");
    await expect(panel.locator("[data-role='assistant']").last()).toContainText("Compacted.");
  } finally {
    await agent.dispose();
    await rm(scripts, { recursive: true, force: true });
  }
});

test("a Claude chat past 200k tokens whose prompt cache has expired offers Compact beside Send; sending compacts first, Full sends as is", async ({ page }) => {
  const scripts = await mkdtemp(join(tmpdir(), "unframed-scripts-"));
  await writeFile(
    join(scripts, "stale.json"),
    JSON.stringify({
      when: "^read everything",
      turns: [
        { text: "Read it all.", usage: { usedTokens: 214_000, maxTokens: 1_000_000 } },
        { text: "Kept everything.", usage: { usedTokens: 230_000, maxTokens: 1_000_000 } },
        { text: "Compacted.", usage: { usedTokens: 20_000, maxTokens: 1_000_000 } },
        { text: "Answered after compacting.", usage: { usedTokens: 24_000, maxTokens: 1_000_000 } },
      ],
    }),
  );
  const agent = await startAgentEngine({ script: scripts });
  try {
    await openCanvas(page, agent);
    const panel = await openNewChat(page);
    const box = promptBox(panel);
    const chip = panel.getByRole("button", { name: /^Compact .* tokens of history before sending$/ });
    await say(panel, "read everything please");
    await expect(panel.locator("[data-role='assistant']")).toContainText("Read it all.");
    await box.pressSequentially("x");
    await expect(chip).toHaveCount(0);

    // Seventy minutes on, the cache has gone: the chip says what compacting saves.
    await page.clock.setFixedTime(Date.now() + 71 * 60_000);
    await box.pressSequentially("y");
    await expect(chip).toHaveText("Compact214k");
    await expect(chip).toHaveAttribute("aria-pressed", "true");
    await expect(panel.getByRole("button", { name: "Compact and send" })).toBeVisible();
    await chip.hover();
    await expect(page.getByText("Next send compacts 214k tokens first.", { exact: true })).toBeVisible();
    await expect(page.getByText("Click to keep full history", { exact: true })).toBeVisible();

    // Full sends the message as it is, and the chip goes once the turn reports its usage.
    await chip.click();
    await expect(chip).toHaveText("Full214k");
    await expect(chip).toHaveAttribute("aria-pressed", "false");
    await box.press("Enter");
    await expect(panel.locator("[data-role='assistant']").last()).toContainText("Kept everything.");
    await page.clock.setFixedTime(Date.now());
    await box.pressSequentially("and now?");
    await expect(chip).toHaveCount(0);

    // Later again, Compact sends /compact first and the message once it is done.
    await page.clock.setFixedTime(Date.now() + 71 * 60_000);
    await box.pressSequentially("!");
    await box.press("Backspace");
    await expect(chip).toHaveText("Compact230k");
    await box.press("Enter");
    await expect(panel.locator("[data-role='assistant']").last()).toContainText("Answered after compacting.");
    await expect(panel.locator("[data-role='user'] [data-testid='message-text']")).toHaveText(["read everything please", "xy", "/compact", "and now?"]);
    await expect(chip).toHaveCount(0);
  } finally {
    await agent.dispose();
    await rm(scripts, { recursive: true, force: true });
  }
});

test("below t3code's compact width the access mode folds into More composer controls, on one line with Send", async ({ page }) => {
  const agent = await startAgentEngine();
  try {
    await openCanvas(page, agent);
    const chatId = await createChat(agent, { title: "Compact" });
    const panel = await openChat(page, "Compact");
    await expect(panel.getByRole("combobox", { name: "Runtime mode" })).toHaveCount(0);
    const more = panel.getByRole("button", { name: "More composer controls" });
    const send = panel.getByRole("button", { name: "Send", exact: true });
    // One line: the More button and Send share a row.
    const [a, b] = [(await more.boundingBox())!, (await send.boundingBox())!];
    expect(Math.abs(a.y + a.height / 2 - (b.y + b.height / 2))).toBeLessThan(4);
    await more.click();
    await expect(page.getByRole("menuitemradio", { name: "Full access" })).toHaveAttribute("aria-checked", "true");
    await page.getByRole("menuitemradio", { name: "Supervised" }).click();
    await expect.poll(async () => (await engineChat(agent, chatId)).runtimeMode).toBe("approval-required");
  } finally {
    await agent.dispose();
  }
});

test.describe("on a narrow window", () => {
  test.use({ viewport: { width: 360, height: 720 } });

  test("no two controls in the Agent tray's footer overlap: the labels truncate first", async ({ page, providers }) => {
    await openCanvas(page, providers);
    const tray = await openNewChat(page);
    await expect(tray.getByTestId("model-picker")).toHaveText(/^Opus/, { timeout: 20_000 });
    const send = tray.getByRole("button", { name: "Send", exact: true });
    const row = send.locator("xpath=ancestor::div[contains(@class,'items-center')][2]");
    const boxes = await row.getByRole("button").evaluateAll((buttons) =>
      buttons.filter((button) => button.getClientRects().length > 0).map((button) => { const box = button.getBoundingClientRect(); return { label: button.getAttribute("aria-label") ?? button.textContent ?? "", left: box.left, right: box.right }; }),
    );
    expect(boxes.length).toBeGreaterThanOrEqual(4);
    const sorted = [...boxes].sort((a, b) => a.left - b.left);
    for (let index = 1; index < sorted.length; index++) expect(sorted[index]!.left, `${sorted[index - 1]!.label} overlaps ${sorted[index]!.label}`).toBeGreaterThanOrEqual(sorted[index - 1]!.right - 0.5);
    const sheet = (await tray.boundingBox())!;
    expect(sorted.at(-1)!.right).toBeLessThanOrEqual(sheet.x + sheet.width);
  });
});
