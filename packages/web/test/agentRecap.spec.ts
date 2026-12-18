import { openCanvas, roomShapes, shapeOnScreen } from "./canvas.ts";
import { putRecords } from "./media.ts";
import { artifactColumn, expect, openNewChat, say, scriptFolder, startAgentEngine } from "./agent.ts";
import { test as base } from "./fixtures.ts";
import type { TestEngine } from "../../engine/test/engineProcess.ts";
import { leaveEditor } from "./editorHarness.ts";

const retitle = (id: string, title: string) => ({ type: "update", id, props: { title } });

const RETITLE = {
  when: "^retitle",
  turns: [{ tools: [{ name: "canvas_write", input: { ops: [retitle("m1", "Intro (red)"), retitle("m2", "Outro (red)")] } }], text: "Retitled both." }],
};

const REFUSED_WRITE = {
  when: "^rewrite the landing page",
  turns: [{ tools: [{ name: "page_write", input: { shapeId: "g1", html: "" } }], text: "The write was refused." }],
};

const REFUSED_EDIT = {
  when: "^change the landing headline",
  turns: [{ tools: [{ name: "page_edit", input: { shapeId: "g1", edits: [{ old_string: "text that is not on the page", new_string: "New headline" }] } }], text: "The edit was refused." }],
};

const RECAPS = {
  when: "^recap",
  turns: [
    { tools: [{ name: "canvas_write", input: { ops: [retitle("m1", "Intro (blue)")] } }], text: "First." },
    { tools: [{ name: "canvas_write", input: { ops: [retitle("m2", "Outro (blue)")] } }], text: "Second." },
    { text: "Streamed reply.", stream: { parts: Array.from({ length: 60 }, (_, index) => `word${index} `), gapMs: 80 } },
  ],
};

const test = base.extend<{ agent: TestEngine }>({
  agent: async ({}, use) => {
    const engine = await startAgentEngine({ script: await scriptFolder({ retitle: RETITLE, refused: REFUSED_WRITE, refusedEdit: REFUSED_EDIT, recaps: RECAPS }) });
    await use(engine);
    await engine.dispose();
  },
});

/** Two motions: Intro beside the sample prompts, Outro far off to the right, out of view. */
const twoMotions = async (engine: TestEngine) => {
  const [intro, outro] = artifactColumn([
    { id: "shape:m1", kind: "motion", title: "Intro" },
    { id: "shape:m2", kind: "motion", title: "Outro" },
  ]);
  await putRecords(engine, [intro, { ...outro, x: 6000, y: 3000 }]);
};

const titleOf = async (engine: TestEngine, id: string) => (await roomShapes(engine, "default", "motion")).find((shape) => shape.id === id)?.props.title;

test("recap cards of earlier turns do not render again while a later turn streams its reply", async ({ page, agent }) => {
  await twoMotions(agent);
  await page.goto(`${agent.origin}/?fps=1`);
  await expect(page.locator("[data-canvas-project] .tl-canvas")).toBeVisible({ timeout: 20_000 });
  const panel = await openNewChat(page);
  const assistant = panel.locator("[data-role='assistant']");
  await say(panel, "recap the first");
  await expect(assistant.last()).toContainText("First.");
  await say(panel, "recap the second");
  await expect(assistant.last()).toContainText("Second.");
  await expect(panel.getByTestId("recap-card")).toHaveCount(2);
  const recapRenders = () =>
    page.evaluate(() => Object.fromEntries(Object.entries((window as any).__fps.renders() as Record<string, number>).filter(([key]) => key.startsWith("recap:"))));
  const before = await recapRenders();
  expect(Object.keys(before)).toHaveLength(2);
  expect(Object.values(before).every((count) => count > 0)).toBe(true);

  await say(panel, "recap with a long reply");
  await expect(assistant.last()).toContainText("word10 ");
  const streaming = await recapRenders();
  await expect(assistant.last()).toContainText("word40 ");
  const streamed = await recapRenders();
  await expect(assistant.last()).toHaveAttribute("data-streaming", "");
  expect(streamed).toEqual(streaming);
});

test("after a turn the recap card lists what it touched with Editor and Locate, folds with Hide and Show, and strikes a deleted shape through", async ({ page, agent }) => {
  await openCanvas(page, agent);
  await twoMotions(agent);
  const panel = await openNewChat(page);
  await say(panel, "retitle both please");
  await expect(panel.locator("[data-role='assistant']").last()).toContainText("Retitled both.");

  const card = panel.getByTestId("recap-card");
  const toggle = card.getByTestId("recap-toggle");
  await expect(toggle).toHaveText("2 filesHide");
  const rows = card.getByTestId("recap-row");
  await expect(rows.getByTestId("recap-label")).toHaveText(["Intro (red)", "Outro (red)"]);
  await expect(rows.nth(1).getByRole("button", { name: "Locate on canvas" })).toBeVisible();
  await expect(rows.getByRole("button", { name: "Editor" })).toHaveCount(2);
  await expect(card.getByRole("button", { name: "View diff" })).toHaveCount(0);

  await expect(shapeOnScreen(page, "shape:m2")).not.toBeInViewport();
  await rows.nth(1).getByRole("button", { name: "Locate on canvas" }).click();
  await expect(shapeOnScreen(page, "shape:m2")).toBeInViewport();

  await toggle.click();
  await expect(toggle).toHaveText("2 filesShow");
  await expect(rows).toHaveCount(0);
  await toggle.click();
  await expect(rows).toHaveCount(2);

  await (await agent.rpc()).call("testCanvas.apply", { project: "default", change: { put: [], remove: ["shape:m2"] }, origin: { kind: "server", id: "test" } });
  await expect(rows.nth(1)).toHaveAttribute("data-deleted", "");
  await expect(rows.nth(1)).toHaveText("Outro (red)deleted");
  await expect(rows.nth(1).getByRole("button")).toHaveCount(0);
  await expect(rows.nth(1).getByTestId("recap-label")).toHaveCSS("text-decoration-line", "line-through");

  // Editor goes into the editor (spec 09).
  await rows.nth(0).getByRole("button", { name: "Editor" }).click();
  const region = page.getByRole("region", { name: "Editing Intro (red)" });
  await expect(region).toBeVisible();
  await leaveEditor(page);
  await expect(region).toHaveCount(0);
});

test("Revert this turn takes the turn's changes back and reads Reverted", async ({ page, agent }) => {
  await openCanvas(page, agent);
  await twoMotions(agent);
  const panel = await openNewChat(page);
  await say(panel, "retitle both please");
  const card = panel.getByTestId("recap-card");
  await card.getByRole("button", { name: "Revert this turn" }).click();
  await expect(card.getByTestId("recap-reverted")).toHaveText("Reverted");
  await expect(card.getByRole("button", { name: "Revert this turn" })).toHaveCount(0);
  await expect.poll(() => titleOf(agent, "shape:m1")).toBe("Intro");
  await expect.poll(() => titleOf(agent, "shape:m2")).toBe("Outro");
  await expect(card.getByTestId("recap-skipped")).toHaveCount(0);
});

test("a revert names the shape it left alone because the person changed it since", async ({ page, agent }) => {
  await openCanvas(page, agent);
  await twoMotions(agent);
  const panel = await openNewChat(page);
  await say(panel, "retitle both please");
  const card = panel.getByTestId("recap-card");
  await expect(card.getByRole("button", { name: "Revert this turn" })).toBeVisible();

  const [intro] = artifactColumn([{ id: "shape:m1", kind: "motion", title: "Hand-made" }]);
  await putRecords(agent, [intro]);
  await card.getByRole("button", { name: "Revert this turn" }).click();
  await expect(card.getByTestId("recap-reverted")).toHaveText("Reverted");
  await expect(card.getByTestId("recap-skipped")).toHaveText("Left 1 shape alone because they changed since: Hand-made (by the person).");
  await expect.poll(() => titleOf(agent, "shape:m2")).toBe("Outro");
  expect(await titleOf(agent, "shape:m1")).toBe("Hand-made");
});

test("a refused page write says what it tried by the page's title, opens to the error the agent read, and gets no recap card", async ({ page, agent }) => {
  await openCanvas(page, agent);
  await putRecords(agent, artifactColumn([{ id: "shape:g1", title: "Landing" }]));
  await expect(shapeOnScreen(page, "shape:g1")).toBeVisible();
  const panel = await openNewChat(page);
  await say(panel, "rewrite the landing page");
  await expect(panel.locator("[data-role='assistant']").last()).toContainText("The write was refused.");

  await panel.getByRole("button", { name: /^Worked for/ }).click();
  const row = panel.getByTestId("work-row").filter({ hasText: "Couldn't write page Landing" });
  await expect(row).toHaveAttribute("data-state", "failed");
  await row.getByRole("button").click();
  await expect(row.getByTestId("work-row-body")).toHaveText("html must be a non-empty string");
  await expect(panel.getByTestId("recap-card")).toHaveCount(0);
});

test("a refused page edit says what it tried by the page's title, opens to the error the agent read, and gets no recap card", async ({ page, agent }) => {
  await openCanvas(page, agent);
  await putRecords(agent, artifactColumn([{ id: "shape:g1", title: "Landing" }]));
  await expect(shapeOnScreen(page, "shape:g1")).toBeVisible();
  const panel = await openNewChat(page);
  await say(panel, "change the landing headline");
  await expect(panel.locator("[data-role='assistant']").last()).toContainText("The edit was refused.");

  await panel.getByRole("button", { name: /^Worked for/ }).click();
  const row = panel.getByTestId("work-row").filter({ hasText: "Couldn't edit page Landing" });
  await expect(row).toHaveAttribute("data-state", "failed");
  await row.getByRole("button").click();
  await expect(row.getByTestId("work-row-body")).toHaveText("page g1 has no file yet; write it with page_write");
  await expect(panel.getByTestId("recap-card")).toHaveCount(0);
});
