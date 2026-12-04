import { readFile } from "node:fs/promises";
import { openCanvas, roomRecords, waitForRoom } from "./canvas.ts";
import { expect, test } from "./fixtures.ts";
import { libraryDialog, openLibraryPanel, panelItem, presetsFile, userPreset, writePresets } from "./library.ts";

test("the Library icon opens the panel: search and type narrow the rows, and the full library opens as the dialog", async ({ page, engine }) => {
  await writePresets(engine, [userPreset("user-portrait", "Portrait retouch", { summary: "Soft light for faces", recipe: { medium: "image" } })]);
  await openCanvas(page, engine);
  const icon = page.getByTestId("sidebar").getByRole("button", { name: "Library" });
  await icon.click();
  await expect(icon).toHaveAttribute("aria-pressed", "true");
  const panel = await openLibraryPanel(page);
  await expect(page.getByTestId("sidebar-panel")).toHaveAttribute("aria-label", "Library");
  await expect(panel.getByRole("heading", { name: "Library" })).toBeVisible();

  const mine = panelItem(page, "Portrait retouch");
  await expect(mine).toContainText("Soft light for faces");
  await expect(mine.locator('[data-chip="recipe"]')).toBeVisible();
  await expect(mine.locator('[data-chip="system"]')).toHaveCount(0);
  await expect(panelItem(page, "Layerize").locator('[data-chip="system"]')).toBeVisible();
  await expect(panelItem(page, "Apple").locator('[data-chip="kit"]')).toBeVisible();

  const search = panel.getByRole("textbox", { name: "Search presets" });
  await search.fill("soft light");
  await expect(panel.getByTestId("panel-preset")).toHaveCount(1);
  await expect(panel.getByTestId("preset-name")).toHaveText(["Portrait retouch"]);
  await search.fill("nothing like this");
  await expect(panel.getByTestId("panel-preset")).toHaveCount(0);
  await expect(panel).toContainText("Nothing matches. Try another type or clear the search.");
  await search.fill("");

  await panel.getByRole("combobox", { name: "Type" }).click();
  await expect(page.getByRole("option")).toHaveText(["All", "Recipes", "Groups", "Flows", "Kits"]);
  await page.getByRole("option", { name: "Kits" }).click();
  for (const kind of await panel.getByTestId("panel-preset").evaluateAll((rows) => rows.map((row) => row.querySelector("[data-chip]")?.getAttribute("data-chip")))) expect(kind).toBe("kit");
  await expect(panelItem(page, "Portrait retouch")).toHaveCount(0);

  await panel.getByRole("button", { name: "Open full library" }).click();
  await expect(libraryDialog(page)).toBeVisible();
  await expect(libraryDialog(page).getByRole("combobox", { name: "Sort" })).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(libraryDialog(page)).toHaveCount(0);

  await icon.click();
  await expect(page.getByTestId("sidebar-panel")).toHaveAttribute("data-state", "closed");
});

test("a row is a button: a click, or Enter, puts the preset on the canvas", async ({ page, engine }) => {
  await writePresets(engine, [userPreset("user-portrait", "Portrait retouch")]);
  await openCanvas(page, engine);
  await openLibraryPanel(page);
  const row = panelItem(page, "Portrait retouch").getByRole("button", { name: "Portrait retouch Group", exact: true });

  await row.click();
  const frames = (records: Awaited<ReturnType<typeof roomRecords>>) => records.filter((record) => record.typeName === "shape" && record.type === "frame");
  await waitForRoom(engine, "default", (all) => (frames(all).length === 1 ? all : undefined));

  await row.focus();
  await page.keyboard.press("Enter");
  await waitForRoom(engine, "default", (all) => (frames(all).length === 2 ? all : undefined));
});

test("your own presets have a row menu whose Delete asks first; system ones have none", async ({ page, engine }) => {
  await writePresets(engine, [userPreset("user-keep", "Keep me"), userPreset("user-drop", "Drop me")]);
  await openCanvas(page, engine);
  await openLibraryPanel(page);
  await expect(panelItem(page, "Layerize").getByRole("button", { name: "Layerize actions" })).toHaveCount(0);

  await panelItem(page, "Drop me").hover();
  await panelItem(page, "Drop me").getByRole("button", { name: "Drop me actions" }).click();
  await page.getByRole("menuitem", { name: "Delete" }).click();
  const alert = page.getByRole("alertdialog");
  await expect(alert.getByRole("heading", { name: "Delete preset?" })).toBeVisible();
  await expect(alert).toContainText("This removes “Drop me” from your library. Shapes already on the canvas are untouched. This can't be undone.");
  await alert.getByRole("button", { name: "Cancel" }).click();
  await expect(panelItem(page, "Drop me")).toBeVisible();

  await panelItem(page, "Drop me").hover();
  await panelItem(page, "Drop me").getByRole("button", { name: "Drop me actions" }).click();
  await page.getByRole("menuitem", { name: "Delete" }).click();
  await page.getByRole("alertdialog").getByRole("button", { name: "Delete preset" }).click();
  await expect(panelItem(page, "Drop me")).toHaveCount(0);
  await expect(panelItem(page, "Keep me")).toBeVisible();
  const saved = JSON.parse(await readFile(presetsFile(engine), "utf8")) as Array<{ id: string }>;
  expect(saved.map((preset) => preset.id)).toEqual(["user-keep"]);
});
