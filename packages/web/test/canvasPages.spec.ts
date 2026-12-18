import type { Locator, Page } from "@playwright/test";
import type { TLRecord } from "tldraw";
import type { TestEngine } from "../../engine/test/engineProcess.ts";
import { startAgentEngine } from "./agent.ts";
import { openCanvas, shapeOnScreen, waitForRoom, type AnyRecord } from "./canvas.ts";
import { expect, test } from "./fixtures.ts";
import { promptShape, seedBoard } from "./nodes.ts";

const openPages = async (page: Page, engine: TestEngine): Promise<Locator> => {
  await openCanvas(page, engine);
  await page.getByTestId("sidebar").getByRole("button", { name: "Pages" }).click();
  return page.getByTestId("canvas-pages");
};

const row = (list: Locator, name: string): Locator => list.getByTestId("canvas-page").filter({ hasText: name });

type PageRecord = { readonly id: string; readonly typeName: string; readonly name: string; readonly index: string };

const namesIn = (records: AnyRecord[]): string[] =>
  (records as unknown as PageRecord[])
    .filter((record) => record.typeName === "page")
    .sort((a, b) => (a.index < b.index ? -1 : 1))
    .map((record) => record.name);

const waitForNames = (engine: TestEngine, names: string[]) =>
  waitForRoom(engine, "default", (records) => (JSON.stringify(namesIn(records)) === JSON.stringify(names) ? true : undefined));

const seedPage = (id: string, name: string, index: string): TLRecord => ({ id: `page:${id}`, typeName: "page", name, index, meta: {} }) as unknown as TLRecord;

test("Pages is the sidebar's first section and lists the file's pages, and Add page opens a new page with its name field", async ({ page, engine }) => {
  const list = await openPages(page, engine);
  await expect(page.getByTestId("sidebar").getByRole("button").first()).toHaveAccessibleName("Pages");
  await expect(page.getByTestId("sidebar-panel").getByRole("heading", { name: "Pages" })).toBeVisible();
  await expect(list.getByTestId("canvas-page")).toHaveText(["Page 1"]);
  await expect(row(list, "Page 1").getByRole("button")).toHaveAttribute("aria-current", "page");

  await page.getByRole("button", { name: "Add page" }).click();
  const field = list.getByRole("textbox", { name: "Page name" });
  await expect(field).toBeFocused();
  await expect(field).toHaveValue("Page 2");
  await field.fill("Hero");
  await field.press("Enter");
  await expect(list.getByTestId("canvas-page")).toHaveText(["Page 1", "Hero"]);
  await expect(row(list, "Hero").getByRole("button")).toHaveAttribute("aria-current", "page");
  await waitForNames(engine, ["Page 1", "Hero"]);

  await row(list, "Page 1").getByRole("button").click();
  await expect(row(list, "Page 1").getByRole("button")).toHaveAttribute("aria-current", "page");
});

test("a double-click renames a page in place: Enter keeps the name, Escape and an empty name keep the old one", async ({ page, engine }) => {
  const list = await openPages(page, engine);
  await row(list, "Page 1").getByRole("button").dblclick();
  const field = list.getByRole("textbox", { name: "Page name" });
  await field.fill("Moodboard");
  await field.press("Escape");
  await expect(list.getByTestId("canvas-page")).toHaveText(["Page 1"]);

  await row(list, "Page 1").getByRole("button").dblclick();
  await field.fill("   ");
  await field.press("Enter");
  await expect(list.getByTestId("canvas-page")).toHaveText(["Page 1"]);

  await row(list, "Page 1").getByRole("button").dblclick();
  await field.fill("Moodboard");
  await field.press("Enter");
  await expect(list.getByTestId("canvas-page")).toHaveText(["Moodboard"]);
  await waitForNames(engine, ["Moodboard"]);
});

test("--- makes a divider and # makes a title, neither of which opens, and the canvas moves to the nearest page", async ({ page, engine }) => {
  await seedBoard(engine, [seedPage("hero", "Hero", "a2"), seedPage("detail", "Detail", "a3")]);
  const list = await openPages(page, engine);
  await expect(list.getByTestId("canvas-page")).toHaveText(["Page 1", "Hero", "Detail"]);

  await row(list, "Hero").getByRole("button").click();
  await row(list, "Hero").getByRole("button").dblclick();
  await list.getByRole("textbox", { name: "Page name" }).fill("---");
  await list.getByRole("textbox", { name: "Page name" }).press("Enter");
  await expect(list.locator('[data-kind="divider"]')).toHaveCount(1);
  await expect(list.getByRole("separator", { name: "Divider" })).toBeVisible();
  await expect(row(list, "Page 1").getByRole("button")).toHaveAttribute("aria-current", "page");

  await row(list, "Page 1").getByRole("button").dblclick();
  await list.getByRole("textbox", { name: "Page name" }).fill("# Shots");
  await list.getByRole("textbox", { name: "Page name" }).press("Enter");
  const title = list.locator('[data-kind="title"]');
  await expect(title).toHaveText("Shots");
  await expect(title.getByRole("button")).toHaveCount(0);
  await expect(row(list, "Detail").getByRole("button")).toHaveAttribute("aria-current", "page");
  await waitForNames(engine, ["# Shots", "---", "Detail"]);

  await title.getByRole("heading").dblclick();
  await expect(list.getByRole("textbox", { name: "Page name" })).toHaveValue("# Shots");
  await list.getByRole("textbox", { name: "Page name" }).fill("Shots");
  await list.getByRole("textbox", { name: "Page name" }).press("Enter");
  await expect(row(list, "Shots").getByRole("button")).toBeVisible();
});

test("a page with shapes keeps them: typing --- puts a divider above it instead", async ({ page, engine }) => {
  await seedBoard(engine, [promptShape("fox", "201", "a lone red fox", { x: 0, y: 0 })]);
  const list = await openPages(page, engine);
  await row(list, "Page 1").getByRole("button").dblclick();
  await list.getByRole("textbox", { name: "Page name" }).fill("---");
  await list.getByRole("textbox", { name: "Page name" }).press("Enter");
  await waitForNames(engine, ["---", "Page 1"]);
  await expect(list.getByTestId("canvas-page").nth(0)).toHaveAttribute("data-kind", "divider");
  await expect(row(list, "Page 1").getByRole("button")).toHaveAttribute("aria-current", "page");
});

test("the right-click menu renames, duplicates and deletes, and never deletes the last page", async ({ page, engine }) => {
  await seedBoard(engine, [promptShape("fox", "201", "a lone red fox", { x: 0, y: 0 })]);
  const list = await openPages(page, engine);

  await row(list, "Page 1").click({ button: "right" });
  await expect(page.getByRole("menuitem")).toHaveText(["Rename", "Duplicate", "Delete"]);
  await expect(page.getByRole("menuitem", { name: "Delete" })).toBeDisabled();
  await page.getByRole("menuitem", { name: "Rename" }).click();
  const field = list.getByRole("textbox", { name: "Page name" });
  await expect(field).toBeFocused();
  await field.fill("Hero");
  await field.press("Enter");

  await row(list, "Hero").click({ button: "right" });
  await page.getByRole("menuitem", { name: "Duplicate" }).click();
  await expect(list.getByTestId("canvas-page")).toHaveText(["Hero", "Hero copy"]);
  await expect(row(list, "Hero copy").getByRole("button")).toHaveAttribute("aria-current", "page");
  const records = await waitForRoom(engine, "default", (all) => {
    const copy = (all as unknown as PageRecord[]).find((record) => record.typeName === "page" && record.name === "Hero copy");
    return copy && all.some((record) => record.typeName === "shape" && record.parentId === copy.id) ? all : undefined;
  });
  expect(records.filter((record) => record.typeName === "shape")).toHaveLength(2);

  await row(list, "Hero copy").click({ button: "right" });
  await page.getByRole("menuitem", { name: "Delete" }).click();
  await expect(list.getByTestId("canvas-page")).toHaveText(["Hero"]);
  await expect(row(list, "Hero").getByRole("button")).toHaveAttribute("aria-current", "page");
  await waitForNames(engine, ["Hero"]);
});

test.describe("as users get it, with no feature flags", () => {
  const plain = test.extend<{ plain: TestEngine }>({
    plain: async ({}, use) => {
      const engine = await startAgentEngine({ env: { UNFRAMED_FEATURES: undefined } });
      await use(engine);
      await engine.dispose();
    },
  });

  plain("an existing file opens as one page, Page 1, holding everything it had", async ({ page, plain: engine }) => {
    await seedBoard(engine, [promptShape("fox", "201", "a lone red fox", { x: 0, y: 0 }), promptShape("cliff", "202", "a windswept cliff", { x: 0, y: 200 })]);
    const list = await openPages(page, engine);
    await expect(list.getByTestId("canvas-page")).toHaveText(["Page 1"]);
    await expect(row(list, "Page 1").getByRole("button")).toHaveAttribute("aria-current", "page");
    await expect(shapeOnScreen(page, "shape:fox")).toBeVisible();
    await expect(shapeOnScreen(page, "shape:cliff")).toBeVisible();

    await page.getByRole("button", { name: "Add page" }).click();
    await list.getByRole("textbox", { name: "Page name" }).press("Enter");
    await expect(list.getByTestId("canvas-page")).toHaveText(["Page 1", "Page 2"]);
    await expect(shapeOnScreen(page, "shape:fox")).toHaveCount(0);
    await row(list, "Page 1").getByRole("button").click();
    await expect(shapeOnScreen(page, "shape:fox")).toBeVisible();
  });
});
