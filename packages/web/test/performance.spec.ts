import { busyBoard, expectFrameBudget, groupedBoard, frameStats, gestureCount, lastGesture, openMetered } from "./board.ts";
import { expect, test } from "./fixtures.ts";
import { openCanvas, roomRecords, shapeOnScreen } from "./canvas.ts";
import { toolbar } from "./generation.ts";

test.describe.configure({ mode: "serial", timeout: 240_000 });

test("on a 300-shape board, dragging one image renders only it and keeps frames; panning renders no shape", async ({ page, engine }) => {
  await openCanvas(page, engine);
  await busyBoard(engine);
  await openMetered(page, engine, 302);

  const dragged = "shape:img-55";
  const box = (await shapeOnScreen(page, dragged).boundingBox())!;
  const start = { x: box.x + box.width / 2, y: box.y + box.height / 2 };
  let before = await gestureCount(page);
  await page.mouse.move(start.x, start.y);
  await page.mouse.down();
  for (let move = 1; move <= 50; move++) {
    await page.mouse.move(start.x + move * 3, start.y + move * 2);
    await page.waitForTimeout(16);
  }
  await page.mouse.up();
  const drag = await lastGesture(page, before);
  const dragStats = frameStats(drag);
  console.log(`drag: median ${dragStats.median.toFixed(2)} ms, over 33 ms ${(dragStats.over33 * 100).toFixed(2)} % of ${dragStats.frames} frames, renders ${JSON.stringify(drag.renders)}, display frame ${drag.frameTime.toFixed(2)} ms`);
  expect(drag.kind).toBe("drag");
  expect(Object.keys(drag.renders).filter((id) => id !== dragged)).toEqual([]);
  expect(drag.renders[dragged] ?? 0).toBeLessThanOrEqual(50);
  expectFrameBudget(dragStats, "drag", { median: 16.7, over33: 0.02 });

  before = await gestureCount(page);
  await page.mouse.move(640, 360);
  for (let step = 0; step < 60; step++) {
    await page.mouse.wheel(step < 30 ? 12 : -12, step < 30 ? 8 : -8);
    await page.waitForTimeout(16);
  }
  const pan = await lastGesture(page, before);
  const panStats = frameStats(pan);
  console.log(`pan: median ${panStats.median.toFixed(2)} ms, over 33 ms ${(panStats.over33 * 100).toFixed(2)} % of ${panStats.frames} frames, renders ${JSON.stringify(pan.renders)}`);
  expect(pan.kind).toBe("wheel");
  expect(pan.renders).toEqual({});

  // The drag did move the image, and the meter does see renders: resizing it changes its props.
  const moved = (await roomRecords(engine, "default")).find((record) => record.id === dragged)!;
  expect(moved.x).toBeGreaterThan(40 + 5 * 260 + 100);
  const now = (await shapeOnScreen(page, dragged).boundingBox())!;
  before = await gestureCount(page);
  await page.mouse.move(now.x + now.width, now.y + now.height);
  await page.mouse.down();
  await page.mouse.move(now.x + now.width + 20, now.y + now.height + 20, { steps: 5 });
  await page.mouse.up();
  const resize = await lastGesture(page, before);
  expect(Object.keys(resize.renders)).toEqual([dragged]);
});

test("on a board of 200 images in 20 groups, a brush that changes the selection recomputes no group's clip and keeps frames", async ({ page, engine }) => {
  await openCanvas(page, engine);
  await groupedBoard(engine, 20, 10);
  await openMetered(page, engine, 220);
  await page.mouse.move(640, 360);
  await page.keyboard.down("Control");
  await page.mouse.wheel(0, 200);
  await page.keyboard.up("Control");
  await page.waitForTimeout(500);
  const top = (await shapeOnScreen(page, "shape:grouped-0").boundingBox())!;
  const bottom = (await shapeOnScreen(page, "shape:grouped-19").boundingBox())!;
  const before = await gestureCount(page);
  await page.mouse.move(top.x - 30, top.y + top.height / 2);
  await page.mouse.down();
  for (let move = 1; move <= 60; move++) {
    const along = move / 60;
    await page.mouse.move(top.x + top.width * 0.3 * along, top.y + top.height / 2 + (bottom.y + bottom.height / 2 - top.y - top.height / 2) * along);
    await page.waitForTimeout(16);
  }
  await page.mouse.up();
  await expect(toolbar(page)).toBeVisible();
  const brush = await lastGesture(page, before);
  const stats = frameStats(brush);
  console.log(`grouped brush: median ${stats.median.toFixed(2)} ms, over 33 ms ${(stats.over33 * 100).toFixed(2)} % of ${stats.frames} frames, clips ${Object.values(brush.clips).reduce((sum, count) => sum + count, 0)}`);
  expect(brush.kind).toBe("drag");
  expect(brush.clips).toEqual({});
  expectFrameBudget(stats, "grouped brush", { median: 16.7, over33: 0.02 });
});

test("no style rule puts a :has() before a universal descendant inside one :is() or :where(), the shape that restyles the whole page on any DOM change", async ({ page, engine }) => {
  await openCanvas(page, engine);
  const costly = await page.evaluate(() => {
    const balanced = (text: string, open: number): number => {
      let depth = 0;
      for (let index = open; index < text.length; index++) {
        const char = text[index];
        if (char === "\\") index++;
        else if (char === "(") depth++;
        else if (char === ")" && --depth === 0) return index;
      }
      return text.length;
    };
    const wraps = (selector: string): boolean => {
      for (const match of selector.matchAll(/:(?:is|where)\(/g)) {
        const open = match.index + match[0].length - 1;
        const argument = selector.slice(open + 1, balanced(selector, open));
        const has = argument.indexOf(":has(");
        if (has === -1) continue;
        const after = argument.slice(balanced(argument, has + 4) + 1);
        if (/^\)*\s*[>~+]?\s*\*$/.test(after.trim())) return true;
      }
      return false;
    };
    const found: string[] = [];
    const walk = (list: CSSRuleList) => {
      for (const rule of Array.from(list)) {
        if (rule instanceof CSSStyleRule && wraps(rule.selectorText)) found.push(rule.selectorText);
        if ("cssRules" in rule) walk((rule as CSSGroupingRule).cssRules);
      }
    };
    for (const sheet of [...Array.from(document.styleSheets), ...document.adoptedStyleSheets]) walk(sheet.cssRules);
    return found;
  });
  expect(costly).toEqual([]);
});
