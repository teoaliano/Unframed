import { expect, test } from "./fixtures.ts";
import { openCanvas, roomRecords, toast } from "./canvas.ts";
import { designSystemButton, kitPanel, openKitPanel } from "./kitPanel.ts";
import { writePresets } from "./library.ts";
import { putRecords } from "./media.ts";
import type { TestEngine } from "../../engine/test/engineProcess.ts";

type KitRecord = { name: string; from?: { presetId: string } };

const kitOf = async (engine: TestEngine, project: string): Promise<KitRecord | undefined> => {
  const document = (await roomRecords(engine, project)).find((record) => record.typeName === "document") as { meta?: { unframed?: { kit?: KitRecord } } } | undefined;
  return document?.meta?.unframed?.kit;
};

const seedKit = (engine: TestEngine, kit: unknown) => putRecords(engine, [{ id: "document:document", typeName: "document", gridSize: 10, name: "", meta: { unframed: { kit } } }]);

const mine = {
  format: 1,
  name: "Mine",
  modes: ["light", "dark"],
  tokens: [
    { path: "color/brand/primary", type: "color", values: { light: "#1a73e8", dark: "#8ab4f8" } },
    { path: "color/surface", type: "color", value: "#ffffff" },
    { path: "font/body", type: "fontFamily", value: "Inter, sans-serif" },
  ],
};

const brand = {
  format: 2,
  id: "kit-brand",
  source: "user",
  savedAt: "2026-09-01T10:00:00.000Z",
  name: "Brand",
  summary: "",
  kind: "kit",
  revision: 1,
  kit: {
    name: "Brand",
    modes: ["light"],
    tokens: [
      { path: "color/brand/primary", type: "color", value: "#0b57d0" },
      { path: "font/display", type: "fontFamily", value: "Fraunces, serif" },
    ],
  },
};

test("the Design system icon opens the panel, and a project with no kit says so and offers to make one", async ({ page, engine }) => {
  await openCanvas(page, engine);
  await designSystemButton(page).click();
  const panel = kitPanel(page);
  await expect(panel.getByRole("heading", { name: "Design system" })).toBeVisible();
  await expect(panel.getByTestId("kit-panel-empty")).toContainText("This project has no kit yet.");
  await panel.getByRole("button", { name: "Make a kit" }).click();
  await expect(page.getByRole("dialog", { name: "Kit" })).toBeVisible();
});

test("the project's kit shows its colour swatches and its type", async ({ page, engine }) => {
  await openCanvas(page, engine);
  await seedKit(engine, mine);
  const panel = await openKitPanel(page);
  const current = panel.getByTestId("kit-panel-current");
  await expect(current).toContainText("Mine");
  await expect(current).toContainText("Inter");
  await expect(current.locator("[data-swatch]")).toHaveCount(2);
  await expect(current.locator("[data-swatch]").first()).toHaveAttribute("data-swatch", "#1a73e8");
  await panel.getByRole("button", { name: "Edit kit" }).click();
  await expect(page.getByRole("dialog", { name: "Kit" }).getByRole("textbox", { name: "Kit name" })).toHaveValue("Mine");
});

test("the library's kits list with their swatches and type, the shipped ones too", async ({ page, engine }) => {
  await writePresets(engine, [brand]);
  await openCanvas(page, engine);
  const panel = await openKitPanel(page);
  const row = panel.locator("[data-kit='kit-brand']");
  await expect(row).toContainText("Brand");
  await expect(row).toContainText("Fraunces");
  await expect(row.locator("[data-swatch='#0b57d0']")).toHaveCount(1);
  await expect.poll(() => panel.locator("[data-kit]").count()).toBeGreaterThan(1);
});

test("applying a library kit over the project's asks first, then changes the project's kit and marks it applied", async ({ page, engine }) => {
  await writePresets(engine, [brand]);
  const project = await openCanvas(page, engine);
  await seedKit(engine, mine);
  const panel = await openKitPanel(page);
  await expect(panel.getByTestId("kit-panel-current")).toContainText("Mine");

  await panel.getByRole("button", { name: "Apply Brand" }).click();
  const confirm = page.getByRole("alertdialog");
  await expect(confirm.getByRole("heading", { name: "Replace this project's kit?" })).toBeVisible();
  await confirm.getByRole("button", { name: "Cancel" }).click();
  await expect.poll(async () => (await kitOf(engine, project))?.name).toBe("Mine");

  await panel.getByRole("button", { name: "Apply Brand" }).click();
  await page.getByRole("alertdialog").getByRole("button", { name: "Apply kit" }).click();
  await expect(toast(page, "Applied “Brand” to this project.")).toBeVisible();
  await expect.poll(() => kitOf(engine, project)).toMatchObject({ name: "Brand", from: { presetId: "kit-brand" } });
  await expect(panel.getByTestId("kit-panel-current")).toContainText("Brand");
  await expect(panel.locator("[data-kit='kit-brand']")).toContainText("Applied");
  await expect(panel.getByRole("button", { name: "Apply Brand" })).toHaveCount(0);
});

test("Edit kit and Apply work from the keyboard", async ({ page, engine }) => {
  await writePresets(engine, [brand]);
  await openCanvas(page, engine);
  const panel = await openKitPanel(page);
  const edit = panel.getByRole("button", { name: "Edit kit" });
  await edit.focus();
  await page.keyboard.press("Enter");
  await expect(page.getByRole("dialog", { name: "Kit" })).toBeVisible();
  await page.keyboard.press("Escape");
  await panel.getByRole("button", { name: "Apply Brand" }).focus();
  await page.keyboard.press("Enter");
  await expect(toast(page, "Applied “Brand” to this project.")).toBeVisible();
});
