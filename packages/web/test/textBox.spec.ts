import type { Page } from "@playwright/test";
import { clearOfDesignPanel, editorFocused, openCanvas, plainText, roomRecords, settledRecord, shapeOnScreen, waitForRoom } from "./canvas.ts";
import { expect, test } from "./fixtures.ts";
import { putRecords, testIndex } from "./media.ts";

const LONG = "shape:long-box";

const paragraphs = Array.from({ length: 40 }, (_, line) => `Line ${line + 1}: a long text that runs well past the height of its box.`);

const longBox = {
  id: LONG,
  typeName: "shape",
  type: "text",
  x: 900,
  y: 120,
  rotation: 0,
  index: testIndex(),
  parentId: "page:page",
  isLocked: false,
  opacity: 1,
  props: {
    color: "black",
    size: "s",
    w: 480,
    font: "sans",
    textAlign: "start",
    autoSize: false,
    scale: 1,
    richText: { type: "doc", content: paragraphs.map((text) => ({ type: "paragraph", content: [{ type: "text", text }] })) },
  },
  meta: { ref: "spec", box: { h: 400 } },
};

const box = (page: Page) => shapeOnScreen(page, LONG).locator("[data-testid='text-box']");
const scroller = (page: Page) => shapeOnScreen(page, LONG).locator("[data-testid='text-box-scroller']");
const cameraOf = (page: Page) => page.locator(".tl-html-layer").first().getAttribute("style");

const atHundredPercent = async (page: Page) => {
  await box(page).click({ position: { x: 20, y: 20 }, force: true });
  await page.keyboard.press("Shift+2");
  await page.waitForTimeout(400);
  await page.keyboard.press("Shift+0");
  await page.waitForTimeout(400);
  await page.keyboard.press("Escape");
  await expect(page.locator(".tl-hit-test-blocker__hidden")).toHaveCount(1);
};

test("Text box in the add menu makes a 480 by 400 box titled with its @id that starts editing", async ({ page, engine }) => {
  await openCanvas(page, engine);
  const before = new Set((await roomRecords(engine, "default")).map((record) => record.id));
  await page.getByRole("button", { name: "Add" }).click();
  await page.getByRole("menuitem", { name: "Text box", exact: true }).click();
  const made = await waitForRoom(engine, "default", (records) => records.find((record) => record.typeName === "shape" && !before.has(record.id)));
  expect(made).toMatchObject({ type: "text", props: { w: 480 }, meta: { box: { h: 400 } } });
  await expect(shapeOnScreen(page, made.id).locator("[data-testid='text-box-header']")).toContainText(`@${made.meta.ref}`);
  await expect(shapeOnScreen(page, made.id).locator("[data-testid='prompt-hint']")).toHaveText("Add text…");
  await editorFocused(page);
  await page.keyboard.type("a brief for the redesign");
  await page.keyboard.press("Escape");
  await expect.poll(async () => plainText(await settledRecord(engine, "default", made.id))).toBe("a brief for the redesign");
});

test("a text box keeps its size whatever its text, the canvas pans over it until it is selected, and then its text scrolls inside it", async ({ page, engine }) => {
  await putRecords(engine, [longBox]);
  await openCanvas(page, engine);
  await atHundredPercent(page);

  const frame = (await box(page).boundingBox())!;
  expect(frame.width).toBeCloseTo(480, 0);
  expect(frame.height).toBeCloseTo(400, 0);
  await expect(scroller(page)).toHaveAttribute("data-more-below", "");
  await expect(scroller(page)).not.toHaveAttribute("data-more-above", "");

  await page.mouse.move(frame.x + frame.width / 2, frame.y + frame.height / 2);
  const before = await cameraOf(page);
  await page.mouse.wheel(0, 120);
  await expect.poll(() => cameraOf(page)).not.toBe(before);
  expect(await scroller(page).evaluate((element) => element.scrollTop)).toBe(0);

  const moved = (await box(page).boundingBox())!;
  await page.mouse.click(moved.x + moved.width / 2, moved.y + 20);
  await expect(scroller(page)).toHaveAttribute("data-scrolls", "true");
  await expect(page.locator(".tl-hit-test-blocker__hidden")).toHaveCount(1);
  const still = await cameraOf(page);
  await page.mouse.move(moved.x + moved.width / 2, moved.y + moved.height / 2);
  await page.mouse.wheel(0, 300);
  await expect.poll(() => scroller(page).evaluate((element) => element.scrollTop)).toBeGreaterThan(0);
  expect(await cameraOf(page)).toBe(still);
  await expect(scroller(page)).toHaveAttribute("data-more-above", "");

  await page.keyboard.press("Escape");
  await expect(scroller(page)).not.toHaveAttribute("data-scrolls", "true");
  await expect.poll(() => scroller(page).evaluate((element) => element.scrollTop)).toBe(0);
});

test("dragging a text box's corner sets its width and height, and the text inside wraps to the new width", async ({ page, engine }) => {
  await putRecords(engine, [longBox]);
  await openCanvas(page, engine);
  await clearOfDesignPanel(page);
  await atHundredPercent(page);
  const frame = (await box(page).boundingBox())!;
  await box(page).click({ position: { x: 20, y: 20 }, force: true });
  const corner = { x: frame.x + frame.width, y: frame.y + frame.height };
  await page.mouse.move(corner.x, corner.y);
  await page.mouse.down();
  for (let step = 1; step <= 10; step++) await page.mouse.move(corner.x + step * 12, corner.y + step * 10);
  await page.mouse.up();
  await expect.poll(async () => (await settledRecord(engine, "default", LONG))?.meta.box.h).toBeCloseTo(500, -1);
  const resized = (await settledRecord(engine, "default", LONG))!;
  expect(resized.props.w).toBeCloseTo(600, -1);
  const grown = (await box(page).boundingBox())!;
  expect(grown.width).toBeCloseTo(resized.props.w, 0);
  expect(grown.height).toBeCloseTo(resized.meta.box.h, 0);
});

test("a prompt with long text still grows with it and has no box", async ({ page, engine }) => {
  const { box: _, ...meta } = longBox.meta;
  await putRecords(engine, [{ ...longBox, props: { ...longBox.props, w: 320 }, meta: { ...meta, sized: true } }]);
  await openCanvas(page, engine);
  await expect(shapeOnScreen(page, LONG).locator("[data-testid='text-box']")).toHaveCount(0);
  await expect(shapeOnScreen(page, LONG).locator("[data-testid='prompt']")).toHaveCount(1);
  const prompt = (await shapeOnScreen(page, LONG).locator("[data-testid='prompt']").boundingBox())!;
  expect(prompt.height).toBeGreaterThan(prompt.width * 3);
});

const SCENE = "shape:sample-scene";

const convert = async (page: Page, id: string, label: string) => {
  const target = shapeOnScreen(page, id).locator("[data-testid='text-box'], [data-testid='prompt']").first();
  const at = (await target.boundingBox())!;
  const point = { x: at.x + at.width / 2, y: at.y + Math.min(at.height / 2, 120) };
  await page.mouse.move(point.x, point.y);
  await page.waitForTimeout(100);
  await page.mouse.click(point.x, point.y, { button: "right" });
  const menu = page.getByTestId("context-menu");
  await expect(menu).toBeVisible();
  await menu.getByRole("menuitem", { name: label, exact: true }).click();
};

test("the right-click menu converts a prompt to a text box and back, keeping its text, its @id and how it wraps", async ({ page, engine }) => {
  await openCanvas(page, engine);
  await clearOfDesignPanel(page);
  const before = (await settledRecord(engine, "default", SCENE))!;
  const promptWidth = (await shapeOnScreen(page, SCENE).locator("[data-testid='prompt']").boundingBox())!.width;

  await convert(page, SCENE, "Convert to text box");
  await expect.poll(async () => (await settledRecord(engine, "default", SCENE))?.meta.box).toBeDefined();
  const boxed = (await settledRecord(engine, "default", SCENE))!;
  expect(boxed.meta.sized).toBeUndefined();
  expect(boxed.meta.ref).toBe(before.meta.ref);
  expect(plainText(boxed)).toBe(plainText(before));
  expect(boxed.x).toBe(before.x);
  expect(boxed.y).toBe(before.y);
  expect(boxed.meta.box.h).toBeGreaterThanOrEqual(160);
  expect(boxed.meta.box.h).toBeLessThanOrEqual(400);
  await expect(shapeOnScreen(page, SCENE).locator("[data-testid='text-box-header']")).toContainText(`@${before.meta.ref}`);
  const scroller = shapeOnScreen(page, SCENE).locator("[data-testid='text-box-scroller']");
  expect(await scroller.evaluate((element) => element.scrollWidth <= element.clientWidth)).toBe(true);

  await convert(page, SCENE, "Convert to prompt");
  await expect.poll(async () => (await settledRecord(engine, "default", SCENE))?.meta.box).toBeUndefined();
  const back = (await settledRecord(engine, "default", SCENE))!;
  expect(back.meta.sized).toBe(true);
  expect(plainText(back)).toBe(plainText(before));
  const prompt = (await shapeOnScreen(page, SCENE).locator("[data-testid='prompt']").boundingBox())!;
  expect(prompt.width).toBeCloseTo(promptWidth, -1);

  await expect(page.getByTestId("context-menu")).toBeHidden();
  await page.keyboard.press("ControlOrMeta+z");
  await waitForRoom(engine, "default", (records) => records.find((record) => record.id === SCENE)?.meta?.box !== undefined);
});

test("converting a selection changes every selected prompt and leaves the other shapes alone", async ({ page, engine }) => {
  await putRecords(engine, [longBox]);
  await openCanvas(page, engine);
  await clearOfDesignPanel(page);
  await page.keyboard.press("Shift+1");
  await page.waitForTimeout(400);
  await page.keyboard.press("ControlOrMeta+a");
  await convert(page, SCENE, "Convert to text box");
  await expect
    .poll(async () => (await roomRecords(engine, "default")).filter((record) => record.type === "text" && record.meta?.box !== undefined).map((record) => record.id).sort())
    .toEqual(["shape:long-box", "shape:sample-scene", "shape:sample-subject"]);
  expect((await settledRecord(engine, "default", LONG))!.meta.box.h).toBe(400);
});
