import { mkdir, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { join } from "node:path";
import type { Page } from "@playwright/test";
import type { TestEngine } from "../../engine/test/engineProcess.ts";
import { openCanvas, roomRecords } from "./canvas.ts";
import { expect, test } from "./fixtures.ts";
import { pngBytes } from "./images.ts";

const { openLinkScript } = createRequire(import.meta.url)("../../../apps/desktop/src/links.js") as { openLinkScript: (url: string) => string };

const home = (page: Page) => page.getByTestId("home");
const card = (page: Page, name: string) => home(page).locator(`[data-home-card][data-name='${name}']`);
const toolbar = (page: Page) => page.getByTestId("home-rename-toolbar");

const openHome = async (page: Page) => {
  await page.getByTestId("home-logo").click();
  await expect(home(page)).toBeVisible();
};

const projects = async (engine: TestEngine) => (await (await engine.rpc()).call("projects.list")).projects;

const savedFolders = async (engine: TestEngine) =>
  (await (await engine.rpc()).call("preferences.get", { keys: ["home.folders"] })).values["home.folders"] as
    | { folders: Array<{ id: string; name: string; color?: string }>; members: Record<string, string> }
    | undefined;

const kitOf = async (engine: TestEngine, project: string) =>
  ((await roomRecords(engine, project)).find((record) => record.id === "document:document") as { meta?: { unframed?: { kit?: { name: string } } } } | undefined)?.meta?.unframed?.kit;

test("the logo opens the Projects home and closes it again, back to the canvas", async ({ page, engine }) => {
  await openCanvas(page, engine, "default");
  const logo = page.getByTestId("home-logo");
  await expect(logo).toHaveAttribute("aria-pressed", "false");
  await openHome(page);
  await expect(logo).toHaveAttribute("aria-pressed", "true");
  await expect(home(page).getByRole("heading", { name: "Projects" })).toBeVisible();

  await logo.click();
  await expect(home(page)).toBeHidden();
  await expect(page.locator("[data-canvas-project='default'] .tl-canvas")).toBeVisible();

  await openHome(page);
  await page.keyboard.press("Escape");
  await expect(home(page)).toBeHidden();

  await openHome(page);
  await page.locator("[role=tab][data-project='default']").click();
  await expect(home(page)).toBeHidden();
});

test("home lists every project with its images", async ({ page, engine }) => {
  await openCanvas(page, engine, "default");
  await (await engine.rpc()).call("projects.create", { name: "beta" });
  await writeFile(join(engine.dataDir, "output", "beta", "one.png"), pngBytes(64, 48, 1));
  await writeFile(join(engine.dataDir, "output", "beta", "two.png"), pngBytes(64, 48, 2));
  await openHome(page);

  await expect(home(page).locator("[data-home-card]")).toHaveCount(2);
  await expect(page.getByTestId("home-count")).toHaveText("0 folders · 2 projects");
  await expect(card(page, "beta").locator("[data-slot=home-card-chip]")).toHaveText("2 images");
  await expect(card(page, "default").locator("[data-slot=home-card-chip]")).toHaveText("0 images");
  const prints = card(page, "beta").locator("[data-slot=home-print] img");
  await expect(prints).toHaveCount(3);
  await expect(prints.first()).toHaveAttribute("src", /\/api\/file\/beta\/(one|two)\.png/);
  await expect.poll(() => prints.first().evaluate((image: HTMLImageElement) => image.naturalWidth)).toBe(64);
});

test("home paints its cards once, most recent first, without reordering as images arrive", async ({ page, engine }) => {
  await openCanvas(page, engine, "default");
  await (await engine.rpc()).call("projects.create", { name: "alpha" });
  await (await engine.rpc()).call("projects.create", { name: "beta" });
  await writeFile(join(engine.dataDir, "output", "beta", "one.png"), pngBytes(64, 48, 1));
  await page.evaluate(() => {
    const orders: string[] = [];
    (window as unknown as { homeOrders: string[] }).homeOrders = orders;
    new MutationObserver(() => {
      const order = [...document.querySelectorAll<HTMLElement>("[data-home-card]")].map((each) => each.dataset.name).join(",");
      if (order !== "" && orders.at(-1) !== order) orders.push(order);
    }).observe(document.body, { subtree: true, childList: true });
  });
  await openHome(page);

  await expect(card(page, "beta").locator("[data-slot=home-card-chip]")).toHaveText("1 image");
  expect(await page.evaluate(() => (window as unknown as { homeOrders: string[] }).homeOrders)).toEqual(["beta,alpha,default"]);
});

test("opening a project from home shows its canvas in a tab", async ({ page, engine }) => {
  await openCanvas(page, engine, "default");
  await (await engine.rpc()).call("projects.create", { name: "beta" });
  await openHome(page);

  await card(page, "beta").getByRole("button", { name: "Open beta" }).click();
  await expect(home(page)).toBeHidden();
  await expect(page.locator("[data-canvas-project='beta'] .tl-canvas")).toBeVisible();
  await expect(page.locator("[role=tab][data-active='true']")).toHaveText("beta");
});

test("a project link closes home and shows the linked canvas", async ({ page, engine }) => {
  await openCanvas(page, engine, "default");
  await (await engine.rpc()).call("projects.create", { name: "beta" });
  await openHome(page);

  await page.evaluate(openLinkScript("unframed://project/beta"));
  await expect(home(page)).toBeHidden();
  await expect(page.locator("[data-canvas-project='beta'] .tl-canvas")).toBeVisible();
  await expect(page.locator("[role=tab][data-active='true']")).toHaveText("beta");
});

test("Ctrl+Tab and Cmd+1 close home and show the tab they switch to", async ({ page, engine }) => {
  await openCanvas(page, engine, "default");
  await (await engine.rpc()).call("projects.create", { name: "beta" });
  await openHome(page);
  await card(page, "beta").getByRole("button", { name: "Open beta" }).click();
  await expect(page.locator("[role=tab][data-active='true']")).toHaveText("beta");

  await openHome(page);
  await page.keyboard.press("Control+Tab");
  await expect(home(page)).toBeHidden();
  await expect(page.locator("[role=tab][data-active='true']")).toHaveText("default");

  await openHome(page);
  await page.keyboard.press("ControlOrMeta+2");
  await expect(home(page)).toBeHidden();
  await expect(page.locator("[role=tab][data-active='true']")).toHaveText("beta");
});

test("the rename toolbar sits on the title: Enter renames, Escape leaves the name as it was", async ({ page, engine }) => {
  await openCanvas(page, engine, "default");
  await (await engine.rpc()).call("projects.create", { name: "beta" });
  await openHome(page);

  await card(page, "beta").hover();
  await card(page, "beta").getByRole("button", { name: "Rename beta" }).click();
  await expect(toolbar(page)).toBeVisible();
  await expect(toolbar(page)).toContainText("0 images");
  await expect(card(page, "beta").locator("[data-slot=home-card-name]")).toBeHidden();
  await expect(toolbar(page).getByRole("button", { name: "Colour" })).toHaveCount(0);
  const field = toolbar(page).getByRole("textbox", { name: "Name" });
  await expect(field).toBeFocused();
  await expect(field).toHaveValue("beta");

  const title = await card(page, "beta").locator("[data-slot=home-card-name]").boundingBox();
  const bar = await toolbar(page).boundingBox();
  expect(Math.abs(bar!.y + bar!.height / 2 - (title!.y + title!.height / 2))).toBeLessThan(2);

  await field.fill("Gamma Shots");
  await field.press("Enter");
  await expect(toolbar(page)).toBeHidden();
  await expect(card(page, "gamma-shots")).toBeVisible();
  await expect.poll(() => projects(engine)).toEqual(["default", "gamma-shots"]);

  await card(page, "gamma-shots").locator("[data-slot=home-card-name]").dblclick();
  await toolbar(page).getByRole("textbox", { name: "Name" }).fill("never");
  await page.keyboard.press("Escape");
  await expect(toolbar(page)).toBeHidden();
  await expect(home(page)).toBeVisible();
  await expect(card(page, "gamma-shots").locator("[data-slot=home-card-name]")).toHaveText("gamma-shots");
  expect(await projects(engine)).toEqual(["default", "gamma-shots"]);
});

test("a new folder is named and coloured from its toolbar, and holds the projects dropped on it", async ({ page, engine }) => {
  await openCanvas(page, engine, "default");
  await (await engine.rpc()).call("projects.create", { name: "beta" });
  await openHome(page);

  await home(page).getByRole("button", { name: "New folder" }).click();
  await expect(toolbar(page)).toBeVisible();
  const field = toolbar(page).getByRole("textbox", { name: "Name" });
  await expect(field).toHaveValue("Untitled folder");
  await field.fill("Brand");
  await field.press("Enter");
  const folder = home(page).locator("[data-home-card=folder]");
  await expect(folder.locator("[data-slot=home-card-name]")).toHaveText("Brand");
  await expect.poll(async () => (await savedFolders(engine))?.folders.map((each) => each.name)).toEqual(["Brand"]);

  await folder.hover();
  await folder.getByRole("button", { name: "Rename Brand" }).click();
  await toolbar(page).getByRole("button", { name: "Colour" }).click();
  const swatches = page.getByRole("group", { name: "Colour swatches" });
  await expect(swatches.getByRole("button")).toHaveCount(13);
  await swatches.getByRole("button", { name: "Blue" }).click();
  await expect(folder.locator("[data-slot=home-folder-dot]")).toHaveAttribute("data-color", "#3e63dd");
  await toolbar(page).getByRole("textbox", { name: "Name" }).press("Enter");
  await expect.poll(async () => (await savedFolders(engine))?.folders[0]?.color).toBe("#3e63dd");

  await folder.hover();
  await folder.getByRole("button", { name: "Rename Brand" }).click();
  await toolbar(page).getByRole("button", { name: "Colour" }).click();
  await page.getByRole("group", { name: "Colour swatches" }).getByRole("button", { name: "Red" }).click();
  await expect(folder.locator("[data-slot=home-folder-dot]")).toHaveAttribute("data-color", "#e5484d");
  await toolbar(page).getByRole("textbox", { name: "Name" }).press("Escape");
  await expect(folder.locator("[data-slot=home-folder-dot]")).toHaveAttribute("data-color", "#3e63dd");
  await expect.poll(async () => (await savedFolders(engine))?.folders[0]?.color).toBe("#3e63dd");

  await card(page, "beta").dragTo(folder);
  await expect(card(page, "beta")).toHaveCount(0);
  await expect(folder.locator("[data-slot=home-card-chip]")).toHaveText("1 project");
  await folder.getByRole("button", { name: "Open Brand" }).click();
  await expect(home(page).getByRole("heading", { name: "Brand" })).toBeVisible();
  await expect(card(page, "beta")).toBeVisible();
  await expect(page.getByTestId("home-count")).toHaveText("1 project");
});

test("New project starts a blank project, or one with a kit, and opens its rename", async ({ page, engine }) => {
  await openCanvas(page, engine, "default");
  await openHome(page);

  await home(page).getByRole("button", { name: "New project" }).click();
  const menu = page.getByRole("menu", { name: "New project" });
  await expect(menu.getByRole("menuitemradio", { name: "None" })).toHaveAttribute("aria-checked", "true");
  await expect(menu.getByRole("menuitemradio", { name: "Apple" })).toBeVisible();
  await menu.getByRole("menuitem", { name: "Blank canvas" }).click();
  await expect(card(page, "untitled-project")).toBeVisible();
  await expect(toolbar(page).getByRole("textbox", { name: "Name" })).toHaveValue("untitled-project");
  await page.keyboard.press("Escape");
  await expect.poll(() => projects(engine)).toEqual(["default", "untitled-project"]);
  expect(await kitOf(engine, "untitled-project")).toBeUndefined();

  await home(page).getByRole("button", { name: "New project" }).click();
  await page.getByRole("menuitemradio", { name: "Apple" }).click();
  await expect(page.getByRole("menuitemradio", { name: "Apple" })).toHaveAttribute("aria-checked", "true");
  await page.getByRole("menuitem", { name: "Blank canvas" }).click();
  await expect(card(page, "untitled-project-2")).toBeVisible();
  await toolbar(page).getByRole("textbox", { name: "Name" }).fill("Launch");
  await toolbar(page).getByRole("textbox", { name: "Name" }).press("Enter");
  await expect(card(page, "launch")).toBeVisible();
  await expect.poll(async () => (await kitOf(engine, "launch"))?.name).toBe("Apple");
});

test("a folder of hundreds of projects keeps only the cards near the view in the page, and scrolling reaches the last", async ({ page, engine }) => {
  await openCanvas(page, engine, "default");
  const names = Array.from({ length: 300 }, (_, index) => `p${String(index).padStart(3, "0")}`);
  await Promise.all(names.map((name) => mkdir(join(engine.dataDir, "output", name))));
  await (await engine.rpc()).call("preferences.set", {
    key: "home.folders",
    value: { folders: [{ id: "f1", name: "Archive" }], members: Object.fromEntries(names.map((name) => [name, "f1"])) },
  });
  await openHome(page);
  await card(page, "f1").getByRole("button", { name: "Open Archive" }).click();
  await expect(page.getByTestId("home-count")).toHaveText("300 projects");
  await expect(card(page, "p000")).toBeInViewport();
  expect(await home(page).locator("[data-home-card]").count()).toBeLessThan(60);
  const height = await home(page).evaluate((element) => element.scrollHeight);

  await card(page, "p000").hover();
  await card(page, "p000").getByRole("button", { name: "Rename p000" }).click();
  await expect(toolbar(page)).toBeVisible();

  await home(page).evaluate((element) => element.scrollTo({ top: element.scrollHeight }));
  await expect(card(page, "p299")).toBeInViewport();
  await expect(toolbar(page)).toBeAttached();
  const held = await card(page, "p000").boundingBox();
  const windowed = await card(page, "p299").boundingBox();
  expect(Math.abs(held!.width - windowed!.width)).toBeLessThan(1);
  expect(await home(page).locator("[data-home-card]").count()).toBeLessThan(60);
  expect(Math.abs((await home(page).evaluate((element) => element.scrollHeight)) - height)).toBeLessThan(2);

  await toolbar(page).getByRole("textbox", { name: "Name" }).press("Escape");
  await expect(toolbar(page)).toBeHidden();
  await expect.poll(() => home(page).locator("[data-home-card]").count()).toBeLessThan(60);
  await home(page).evaluate((element) => element.scrollTo({ top: 0 }));
  await expect(card(page, "p000")).toBeInViewport();
});

test("home follows a project renamed or deleted from its tab while it is open", async ({ page, engine }) => {
  await openCanvas(page, engine, "default");
  const rpc = await engine.rpc();
  await rpc.call("projects.create", { name: "board" });
  await rpc.call("projects.create", { name: "spare" });
  await rpc.call("preferences.set", { key: "home.folders", value: { folders: [{ id: "f", name: "Brand" }], members: { board: "f" } } });
  for (const project of ["board", "spare", "default"]) {
    await page.getByRole("button", { name: "All projects" }).click();
    await page.getByRole("menuitemradio", { name: project }).click();
    await expect(page.locator("[role=tab][data-active='true']")).toHaveText(project);
  }
  await openHome(page);
  const folder = home(page).locator("[data-home-card=folder]");
  await expect(home(page).locator("[data-home-card]")).toHaveCount(3);

  await page.locator("[role=tab][data-project='board']").click({ button: "right" });
  await page.getByRole("menuitem", { name: "Rename project" }).click();
  const field = page.getByRole("dialog", { name: "Rename project" }).getByLabel("Project name");
  await field.fill("final board");
  await field.press("Enter");
  await expect(page.getByRole("dialog", { name: "Rename project" })).toHaveCount(0);
  await expect.poll(async () => (await savedFolders(engine))?.members).toEqual({ "final-board": "f" });
  await expect(home(page)).toBeVisible();
  await expect(card(page, "board")).toHaveCount(0);
  await expect(folder.locator("[data-slot=home-card-chip]")).toHaveText("1 project");
  await folder.getByRole("button", { name: "Open Brand" }).click();
  await card(page, "final-board").getByRole("button", { name: "Open final-board" }).click();
  await expect(home(page)).toBeHidden();
  await expect(page.locator("[role=tab][data-active='true']")).toHaveText("final-board");

  await openHome(page);
  await expect(card(page, "spare")).toBeVisible();
  await page.locator("[role=tab][data-project='spare']").click({ button: "right" });
  await page.getByRole("menuitem", { name: "Delete project" }).click();
  await page.getByRole("alertdialog", { name: "Delete project?" }).getByRole("button", { name: "Delete project" }).click();
  await expect.poll(() => projects(engine)).toEqual(["default", "final-board"]);
  await expect(home(page)).toBeVisible();
  await expect(card(page, "spare")).toHaveCount(0);
  await expect(home(page).locator("[data-home-card]")).toHaveCount(2);
});
