import type { Page } from "@playwright/test";
import { centre, openCanvas, shapeOnScreen, toast } from "./canvas.ts";
import { expect, test } from "./agent.ts";
import { filledArtifact } from "./artifacts.ts";

test.use({ permissions: ["clipboard-read", "clipboard-write"] });

/** Keeps every text the page puts on the clipboard, which other workers share, so a test reads its own copy. */
const recordCopies = (page: Page) =>
  page.addInitScript(() => {
    const copies: string[] = [];
    (window as { copies?: string[] }).copies = copies;
    const writeText = navigator.clipboard.writeText.bind(navigator.clipboard);
    Object.defineProperty(navigator.clipboard, "writeText", { configurable: true, value: (text: string) => (copies.push(text), writeText(text)) });
  });

const lastCopy = (page: Page) => page.evaluate(() => (window as { copies?: string[] }).copies?.at(-1));

const onBoard = async (page: Page, engine: Parameters<typeof openCanvas>[1]) => {
  await recordCopies(page);
  await openCanvas(page, engine);
  await filledArtifact(engine, { id: "shape:landing", kind: "page", ref: "150", at: { x: -520, y: -40 }, size: { w: 300, h: 200 }, title: "Landing", html: "<h1>Welcome</h1>" });
  await filledArtifact(engine, { id: "shape:pricing", kind: "page", ref: "151", at: { x: -120, y: -40 }, size: { w: 300, h: 200 }, title: "Pricing", html: "<h1>Pricing</h1>" });
  await expect(shapeOnScreen(page, "shape:landing")).toBeVisible();
  await expect(shapeOnScreen(page, "shape:pricing")).toBeVisible();
};

const rightClickShape = async (page: Page, id: string, onLabel = false) => {
  const box = (await shapeOnScreen(page, id).boundingBox())!;
  // A selected page is live and takes the pointer, so a right-click on its label reaches the canvas.
  const at = onLabel ? { x: box.x + 20, y: box.y - 8 } : await centre(shapeOnScreen(page, id));
  // tldraw updates the hover at most every 32 ms, so the press waits for the pointer to settle on the shape.
  await page.mouse.move(at.x, at.y);
  await page.waitForTimeout(100);
  await page.mouse.click(at.x, at.y, { button: "right" });
  await expect(page.getByTestId("context-menu")).toBeVisible();
};

test("the project menu copies the open project's link and says so", async ({ page, agent }) => {
  await onBoard(page, agent);
  await page.getByRole("button", { name: "All projects" }).click();
  await page.getByRole("menuitem", { name: "Copy link" }).click();
  await expect.poll(() => lastCopy(page)).toBe("unframed://project/default");
  await expect(toast(page, "Link copied")).toBeVisible();
});

test("a project tab's menu copies that project's link, open or not", async ({ page, agent }) => {
  await onBoard(page, agent);
  await (await agent.rpc()).call("projects.create", { name: "Summer Shoot" });
  await page.getByRole("button", { name: "All projects" }).click();
  await page.getByRole("menuitemradio", { name: "summer-shoot" }).click();
  await expect(page.locator("[data-canvas-project='summer-shoot'] .tl-canvas")).toBeVisible();

  await page.locator("[role=tab][data-project='default']").click({ button: "right" });
  await page.getByTestId("tab-menu").getByRole("menuitem", { name: "Copy link" }).click();
  await expect.poll(() => lastCopy(page)).toBe("unframed://project/default");

  await page.locator("[role=tab][data-project='summer-shoot']").click({ button: "right" });
  await page.getByTestId("tab-menu").getByRole("menuitem", { name: "Copy link" }).click();
  await expect.poll(() => lastCopy(page)).toBe("unframed://project/summer-shoot");
});

test("a page's right-click menu copies its page link; with more selected, a link to them all", async ({ page, agent }) => {
  await onBoard(page, agent);
  await rightClickShape(page, "shape:landing");
  await page.getByTestId("context-menu").getByRole("menuitem", { name: "Copy link" }).click();
  await expect.poll(() => lastCopy(page)).toBe("unframed://project/default/page/landing");
  await expect(toast(page, "Link copied")).toBeVisible();

  const label = async (id: string) => {
    const box = (await shapeOnScreen(page, id).boundingBox())!;
    return { x: box.x + 20, y: box.y - 8 };
  };
  const landing = await label("shape:landing");
  await page.mouse.click(landing.x, landing.y);
  const pricing = await label("shape:pricing");
  await page.keyboard.down("Shift");
  await page.mouse.click(pricing.x, pricing.y);
  await page.keyboard.up("Shift");
  await rightClickShape(page, "shape:pricing", true);
  await page.getByTestId("context-menu").getByRole("menuitem", { name: "Copy link" }).click();
  const copied = await lastCopy(page);
  expect(copied).toMatch(/^unframed:\/\/project\/default\/shapes\//);
  expect(copied!.split("/shapes/")[1]!.split(",").sort()).toEqual(["landing", "pricing"]);
});

test("a page's editor tab copies the page's link", async ({ page, agent }) => {
  await onBoard(page, agent);
  const at = await centre(shapeOnScreen(page, "shape:pricing"));
  await page.mouse.click(at.x, at.y);
  await page.getByRole("button", { name: "Editor", exact: true }).click();
  await expect(page.getByRole("region", { name: "Editing Pricing" })).toBeVisible();
  await page.locator("[data-slot=top-bar] [role=tab][data-variant='secondary']").click({ button: "right" });
  await page.getByTestId("tab-menu").getByRole("menuitem", { name: "Copy link" }).click();
  await expect.poll(() => lastCopy(page)).toBe("unframed://project/default/page/pricing");
});
