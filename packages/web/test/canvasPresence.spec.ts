import { emptyCanvasPoint, openCanvas } from "./canvas.ts";
import { expect, test } from "./fixtures.ts";
import { emptyMedia, putRecords } from "./media.ts";

test("a window on another browser or device shares the project's shapes but never shows the other window's cursor", async ({ page, engine }) => {
  await openCanvas(page, engine);
  const elsewhere = await page.context().browser()!.newContext();
  const second = await elsewhere.newPage();
  await openCanvas(second, engine);
  const at = await emptyCanvasPoint(page);
  for (let step = 0; step < 10; step++) await page.mouse.move(at.x + step * 12, at.y + step * 8);
  await putRecords(engine, [emptyMedia("shape:shared", "image", "150", { x: 0, y: 0 })]);
  await expect(second.locator('[data-shape-id="shape:shared"]')).toBeVisible();
  await page.bringToFront();
  for (let step = 0; step < 20; step++) {
    await page.mouse.move(at.x - step * 12, at.y - step * 8);
    await page.waitForTimeout(50);
  }
  await second.waitForTimeout(1500);
  await expect(second.locator(".tl-collaborator__cursor")).toHaveCount(0);
  await expect(page.locator(".tl-collaborator__cursor")).toHaveCount(0);
  await elsewhere.close();
});
