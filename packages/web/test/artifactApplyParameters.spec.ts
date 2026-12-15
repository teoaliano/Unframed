import { readFile } from "node:fs/promises";
import type { Locator, Page } from "@playwright/test";
import { applyParametersInstruction, BRIDGE_TAG } from "@unframed/domain";
import type { TestEngine } from "../../engine/test/engineProcess.ts";
import { connectTab } from "../../engine/test/syncClient.ts";
import { centre, openCanvas, roomShapes, shapeOnScreen } from "./canvas.ts";
import { createChat, engineChats, expect, openChat, openedChat, test, userTexts } from "./agent.ts";
import { dialsPage, expressionPage, filledArtifact, insideFrame, projectPath, writeBridge } from "./artifacts.ts";
import { clickShape } from "./generation.ts";
import { editor } from "./editorHarness.ts";

const look = (values: Record<string, unknown>) => applyParametersInstruction({ name: "Look", kind: "page", title: "Tuned", values });
const parametersToggle = (page: Page) => page.getByTestId("selection-toolbar").getByRole("button", { name: "Parameters" });
const canvasPanel = (page: Page) => page.getByRole("region", { name: "Parameters for Tuned" });

const UNWRITABLE = expressionPage("{ size: [base, 8, 40] }");

const onBoard = async (page: Page, engine: TestEngine, options: { at?: { x: number; y: number }; html?: string; dials?: Record<string, unknown> } = {}) => {
  await openCanvas(page, engine);
  await writeBridge(engine);
  await filledArtifact(engine, {
    id: "shape:tuned",
    kind: "page",
    ref: "150",
    at: options.at ?? { x: -520, y: -40 },
    size: { w: 300, h: 200 },
    title: "Tuned",
    html: options.html ?? dialsPage({ size: [12, 8, 40] }),
    ...(options.dials === undefined ? {} : { dials: options.dials }),
  });
  await expect(shapeOnScreen(page, "shape:tuned")).toBeVisible();
};

const tunedProps = async (engine: TestEngine, type = "page") => (await roomShapes(engine, "default", type)).find((record) => record.id === "shape:tuned")?.props as { file: string; dials?: Record<string, unknown> };
const fileText = async (engine: TestEngine, type = "page") => readFile(projectPath(engine, (await tunedProps(engine, type)).file), "utf8");


const railColumn = (page: Page) => editor(page).locator('[data-editor-column="rail"]');
const chatShown = (scope: Locator, name: string | RegExp) => scope.locator("aside[data-view='chat']").getByRole("heading", { name });

const editorFrame = (page: Page) => editor(page).frameLocator("iframe[data-artifact-frame]");

const setFromAnotherTab = async (engine: TestEngine, dials: Record<string, unknown>) => {
  const tab = await connectTab(engine.port, "default");
  await tab.loaded;
  const current = tab.get("shape:tuned");
  await tab.put([{ ...current, props: { ...current.props, dials } }]);
  await tab.close();
};

const openEditorParameters = async (page: Page) => {
  const at = await centre(shapeOnScreen(page, "shape:tuned"));
  await page.mouse.dblclick(at.x, at.y);
  await expect(page.getByRole("region", { name: "Editing Tuned" })).toBeVisible();
  await editor(page).locator('[data-editor-column="parameters"]').getByRole("tab", { name: "Parameters" }).click();
  await expect(editor(page).getByRole("button", { name: "Apply" })).toBeVisible();
};

test("in the editor, Apply sends to the chat its rail shows, even when it is not the artifact's newest", async ({ page, agent }) => {
  await onBoard(page, agent, { html: UNWRITABLE, dials: { size: 30 } });
  const older = await createChat(agent, { title: "Older", tags: ["shape:tuned"], createdAt: "2026-01-01T00:00:00.000Z" });
  const newer = await createChat(agent, { title: "Newer", tags: ["shape:tuned"], createdAt: "2026-01-02T00:00:00.000Z" });
  await openEditorParameters(page);
  await railColumn(page).locator("[data-chat-id]").filter({ hasText: "Older" }).click();
  await expect(chatShown(railColumn(page), "Older")).toBeVisible();

  await editor(page).getByRole("button", { name: "Apply" }).click();
  await expect(editor(page).getByRole("button", { name: "Sent" })).toBeVisible({ timeout: 10_000 });
  expect(await userTexts(agent, older)).toEqual([look({ size: 30 })]);
  expect(await userTexts(agent, newer)).toEqual([]);
  await expect(chatShown(railColumn(page), "Older")).toBeVisible();
});

test("in the editor with no chat shown, Apply starts the artifact's own chat and shows it", async ({ page, agent }) => {
  await onBoard(page, agent, { html: UNWRITABLE, dials: { size: 30 } });
  await openEditorParameters(page);
  await editor(page).getByRole("button", { name: "Apply" }).click();
  await expect(editor(page).getByRole("button", { name: "Sent" })).toBeVisible({ timeout: 10_000 });
  const [chat] = await engineChats(agent);
  expect(chat?.tags).toEqual(["shape:tuned"]);
  expect(await userTexts(agent, chat!.id)).toEqual([look({ size: 30 })]);
  await expect(railColumn(page).locator("aside[data-view='chat']").getByText(/^Update the unframed\.dials configuration/)).toHaveCount(1);
});

test("on the canvas with the rail open on a chat, Apply sends there and leaves the rail as it is", async ({ page, agent }) => {
  await onBoard(page, agent, { at: { x: 120, y: -40 }, html: UNWRITABLE, dials: { size: 30 } });
  const older = await createChat(agent, { title: "Older", tags: ["shape:tuned"], createdAt: "2026-01-01T00:00:00.000Z" });
  const newer = await createChat(agent, { title: "Newer", tags: ["shape:tuned"], createdAt: "2026-01-02T00:00:00.000Z" });
  await clickShape(page, "shape:tuned");
  await openChat(page, "Older");
  await expect(chatShown(page.locator("body"), "Older")).toBeVisible();
  await parametersToggle(page).click();
  await canvasPanel(page).getByRole("button", { name: "Apply" }).click();
  await expect(canvasPanel(page).getByRole("button", { name: "Sent" })).toBeVisible({ timeout: 10_000 });
  expect(await userTexts(agent, older)).toEqual([look({ size: 30 })]);
  expect(await userTexts(agent, newer)).toEqual([]);
  await expect(chatShown(page.locator("body"), "Older")).toBeVisible();
});

test("on the canvas with the rail closed, Apply uses the artifact's own chat and opens the rail on it", async ({ page, agent }) => {
  await onBoard(page, agent, { html: UNWRITABLE, dials: { size: 30 } });
  const own = await createChat(agent, { title: "Own", tags: ["shape:tuned"] });
  await clickShape(page, "shape:tuned");
  await parametersToggle(page).click();
  await expect(openedChat(page)).toHaveCount(0);
  await canvasPanel(page).getByRole("button", { name: "Apply" }).click();
  await expect(canvasPanel(page).getByRole("button", { name: "Sent" })).toBeVisible({ timeout: 10_000 });
  expect(await userTexts(agent, own)).toEqual([look({ size: 30 })]);
  await expect(chatShown(page.locator("body"), "Own")).toBeVisible();
});

test("a double-click on Apply sends once, and Add a parameter waits while it sends", async ({ page, agent }) => {
  await onBoard(page, agent, { html: UNWRITABLE, dials: { size: 30 } });
  const own = await createChat(agent, { title: "Own", tags: ["shape:tuned"] });
  await openEditorParameters(page);
  await editor(page).getByRole("button", { name: "Apply" }).dblclick();
  await expect(editor(page).getByRole("button", { name: "Sent" })).toBeVisible({ timeout: 10_000 });
  await expect(editor(page).locator('[data-editor-column="rail"]').getByText(/^Update the unframed\.dials configuration/)).toHaveCount(1);
  expect(await userTexts(agent, own)).toEqual([look({ size: 30 })]);
});

test("Apply sends the values the shape holds now, also after another tab changed them", async ({ page, agent }) => {
  await onBoard(page, agent, { html: UNWRITABLE });
  const own = await createChat(agent, { title: "Own", tags: ["shape:tuned"] });
  await openEditorParameters(page);
  await expect(editorFrame(page).locator("#values")).toHaveText('{"size":12}');
  await setFromAnotherTab(agent, { size: 30 });
  await expect(editorFrame(page).locator("#values")).toHaveText('{"size":30}', { timeout: 10_000 });
  await editor(page).getByRole("button", { name: "Apply" }).click();
  await expect(editor(page).getByRole("button", { name: "Sent" })).toBeVisible({ timeout: 10_000 });
  expect(await userTexts(agent, own)).toEqual([look({ size: 30 })]);
});

test("a dial moved here after another tab's change is what Apply sends", async ({ page, agent }) => {
  await onBoard(page, agent, { html: UNWRITABLE });
  const own = await createChat(agent, { title: "Own", tags: ["shape:tuned"] });
  await openEditorParameters(page);
  await setFromAnotherTab(agent, { size: 30 });
  await expect(editorFrame(page).locator("#values")).toHaveText('{"size":30}', { timeout: 10_000 });
  const slider = editor(page).getByTestId("artifact-dials").getByRole("slider", { name: "Size" });
  await slider.focus();
  await page.keyboard.press("ArrowUp");
  await expect(editorFrame(page).locator("#values")).toHaveText('{"size":13}');
  await editor(page).getByRole("button", { name: "Apply" }).click();
  await expect(editor(page).getByRole("button", { name: "Sent" })).toBeVisible({ timeout: 10_000 });
  expect(await userTexts(agent, own)).toEqual([look({ size: 13 })]);
});

test("on the canvas, a sent box leaves the focus to the rail it opened rather than taking it back to its button", async ({ page, agent }) => {
  await onBoard(page, agent);
  await clickShape(page, "shape:tuned");
  await parametersToggle(page).click();
  const panel = canvasPanel(page);
  await panel.getByRole("button", { name: "Add a parameter" }).click();
  await panel.getByRole("textbox", { name: "Add a parameter" }).fill("the title size");
  await page.keyboard.press("Enter");
  await expect(panel.getByRole("textbox", { name: "Add a parameter" })).toHaveCount(0, { timeout: 10_000 });
  await expect(openedChat(page)).toBeVisible();
  await expect(panel.getByRole("button", { name: "Add a parameter" })).not.toBeFocused();
  expect(await engineChats(agent)).toHaveLength(1);
});


test("on the canvas, Apply writes the tuned values into the file as its defaults, clears them from the shape, and asks no agent", async ({ page, agent }) => {
  await onBoard(page, agent, { dials: { size: 20 } });
  const before = (await tunedProps(agent)).file;
  await clickShape(page, "shape:tuned");
  await parametersToggle(page).click();
  await canvasPanel(page).getByRole("button", { name: "Apply" }).click();
  await expect(canvasPanel(page).getByRole("button", { name: "Applied" })).toBeVisible({ timeout: 10_000 });
  await expect.poll(async () => (await tunedProps(agent)).file).not.toBe(before);
  await expect.poll(async () => (await tunedProps(agent)).dials).toEqual({});
  expect(await fileText(agent)).toContain('{"size":[20,8,40]}');
  await expect(insideFrame(page, "shape:tuned").locator("#values")).toHaveText('{"size":20}', { timeout: 10_000 });
  await expect(canvasPanel(page).getByRole("button", { name: "Apply" })).toBeDisabled({ timeout: 10_000 });
  expect(await engineChats(agent)).toEqual([]);
});

test("Apply stays off until a value differs from the file", async ({ page, agent }) => {
  await onBoard(page, agent);
  await clickShape(page, "shape:tuned");
  await parametersToggle(page).click();
  await expect(canvasPanel(page).getByRole("button", { name: "Apply" })).toBeDisabled();
});

test("undo after Apply puts back the old file and the tuned values together", async ({ page, agent }) => {
  await onBoard(page, agent, { dials: { size: 20 } });
  const before = (await tunedProps(agent)).file;
  await clickShape(page, "shape:tuned");
  await parametersToggle(page).click();
  await canvasPanel(page).getByRole("button", { name: "Apply" }).click();
  await expect.poll(async () => (await tunedProps(agent)).file).not.toBe(before);
  await page.getByRole("toolbar", { name: "Actions" }).getByRole("button", { name: /^Undo/ }).click();
  await expect.poll(async () => tunedProps(agent)).toMatchObject({ file: before, dials: { size: 20 } });
});

test("in the editor, a dial moved and applied is written into the file", async ({ page, agent }) => {
  await onBoard(page, agent);
  await openEditorParameters(page);
  const before = (await tunedProps(agent)).file;
  const slider = editor(page).getByTestId("artifact-dials").getByRole("slider", { name: "Size" });
  await slider.focus();
  await page.keyboard.press("ArrowUp");
  await expect(editorFrame(page).locator("#values")).toHaveText('{"size":13}');
  await editor(page).getByRole("button", { name: "Apply" }).click();
  await expect(editor(page).getByRole("button", { name: "Applied" })).toBeVisible({ timeout: 10_000 });
  await expect.poll(async () => (await tunedProps(agent)).file).not.toBe(before);
  expect(await fileText(agent)).toContain('{"size":[13,8,40]}');
  expect(await engineChats(agent)).toEqual([]);
});

test("Apply writes what it can and sends only the rest to the agent", async ({ page, agent }) => {
  await onBoard(page, agent, { html: expressionPage("{ size: [base, 8, 40], gap: [4, 0, 20] }"), dials: { size: 30, gap: 10 } });
  const own = await createChat(agent, { title: "Own", tags: ["shape:tuned"] });
  await clickShape(page, "shape:tuned");
  await parametersToggle(page).click();
  await canvasPanel(page).getByRole("button", { name: "Apply" }).click();
  await expect(canvasPanel(page).getByRole("button", { name: "Sent" })).toBeVisible({ timeout: 10_000 });
  await expect.poll(async () => fileText(agent)).toContain("{ size: [base, 8, 40], gap: [10, 0, 20] }");
  await expect.poll(async () => (await tunedProps(agent)).dials).toEqual({ size: 30 });
  expect(await userTexts(agent, own)).toEqual([look({ size: 30 })]);
});

test("Apply sends every value to the agent when it cannot find the dials call in the file", async ({ page, agent }) => {
  const html = dialsPage({ size: [12, 8, 40] }).replace("unframed.dials(", "window.unframed.dials(");
  await onBoard(page, agent, { html, dials: { size: 30 } });
  const before = await tunedProps(agent);
  const own = await createChat(agent, { title: "Own", tags: ["shape:tuned"] });
  await clickShape(page, "shape:tuned");
  await parametersToggle(page).click();
  await canvasPanel(page).getByRole("button", { name: "Apply" }).click();
  await expect(canvasPanel(page).getByRole("button", { name: "Sent" })).toBeVisible({ timeout: 10_000 });
  expect(await userTexts(agent, own)).toEqual([look({ size: 30 })]);
  expect(await tunedProps(agent)).toMatchObject({ file: before.file, dials: { size: 30 } });
});

const MOTION = `<!doctype html><html><head><style>#root{position:relative;width:640px;height:360px;background:#000;overflow:hidden}#dot{position:absolute;left:20px;top:120px;width:60px;height:60px;background:#f00}</style></head><body>
<div id="root" data-composition-id="main" data-start="0" data-duration="4" data-width="640" data-height="360"><div id="dot" class="clip" data-start="0" data-duration="4"></div></div>
<script src="gsap.js"></script><script>
const tl = gsap.timeline({ paused: true });
window.__timelines = { main: tl };
unframed.dials("Move", { toX: [300, 0, 500], dur: [2, 0.5, 3] }, function (v) {
  tl.clear();
  tl.fromTo("#dot", { x: 0 }, { x: v.toX, duration: v.dur }, 0);
});
</script></body></html>`;

test("on a motion, Apply writes a timing the timeline is built from straight into its file", async ({ page, agent }) => {
  test.setTimeout(120_000);
  await openCanvas(page, agent);
  await filledArtifact(agent, { id: "shape:tuned", kind: "motion", ref: "150", at: { x: -520, y: -40 }, size: { w: 480, h: 270 }, title: "Tuned", html: MOTION, dials: { toX: 420, dur: 1.5 } });
  await expect(shapeOnScreen(page, "shape:tuned")).toBeVisible();
  const before = (await tunedProps(agent, "motion")).file;
  await clickShape(page, "shape:tuned");
  await parametersToggle(page).click();
  await canvasPanel(page).getByRole("button", { name: "Apply" }).click();
  await expect(canvasPanel(page).getByRole("button", { name: "Applied" })).toBeVisible({ timeout: 30_000 });
  await expect.poll(async () => (await tunedProps(agent, "motion")).file).not.toBe(before);
  const text = await fileText(agent, "motion");
  expect(text).toContain("{ toX: [420, 0, 500], dur: [1.5, 0.5, 3] }");
  expect(text).toContain("{ x: v.toX, duration: v.dur }");
  await expect.poll(async () => (await tunedProps(agent, "motion")).dials).toEqual({});
  expect(await engineChats(agent)).toEqual([]);
});
