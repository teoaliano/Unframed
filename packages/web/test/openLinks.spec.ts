import { createRequire } from "node:module";
import type { Page } from "@playwright/test";
import { openCanvas, shapeOnScreen, toast } from "./canvas.ts";
import { expect, test } from "./agent.ts";
import { filledArtifact } from "./artifacts.ts";
import { toolbar } from "./generation.ts";

const { openLinkScript } = createRequire(import.meta.url)("../../../apps/desktop/src/links.js") as { openLinkScript: (url: string) => string };

/** What the desktop shell does with a link once the page has loaded: the same script, run in the page. */
const openLink = (page: Page, url: string) => page.evaluate(openLinkScript(url));

const activeTab = (page: Page) => page.locator("[data-slot=top-bar] [role=tab][data-active='true']");

test("a project link opens that project in its tab", async ({ page, agent }) => {
  await openCanvas(page, agent);
  await (await agent.rpc()).call("projects.create", { name: "Summer Shoot" });
  await openLink(page, "unframed://project/summer-shoot");
  await expect(page.locator("[data-canvas-project='summer-shoot'] .tl-canvas")).toBeVisible();
  await expect(activeTab(page)).toHaveText("summer-shoot");

  await openLink(page, "unframed://project/default");
  await expect(page.locator("[data-canvas-project='default'] .tl-canvas")).toBeVisible();
  await expect(activeTab(page)).toHaveText("default");
});

test("a page link opens its project and the page's editor", async ({ page, agent }) => {
  await (await agent.rpc()).call("projects.create", { name: "elsewhere" });
  await openCanvas(page, agent);
  await openLink(page, "unframed://project/elsewhere");
  await expect(activeTab(page)).toHaveText("elsewhere");
  await filledArtifact(agent, { id: "shape:pricing", kind: "page", ref: "151", at: { x: -120, y: -40 }, size: { w: 300, h: 200 }, title: "Pricing", html: "<h1>Pricing</h1>" });
  await openLink(page, "unframed://project/default/page/pricing");
  await expect(page.getByRole("region", { name: "Editing Pricing" })).toBeVisible();
  await expect(activeTab(page)).toHaveAccessibleName("Pricing");
});

test("a shapes link selects those shapes on their project's canvas", async ({ page, agent }) => {
  await openCanvas(page, agent);
  await expect(shapeOnScreen(page, "shape:sample-scene")).toBeVisible();
  await openLink(page, "unframed://project/default/shapes/sample-scene,sample-subject");
  await expect(toolbar(page).getByTestId("selection-hint")).toHaveText("2 selected");
});

test("a link that arrives as the page loads, as on a cold start, waits for the projects and then opens", async ({ page, agent }) => {
  await (await agent.rpc()).call("projects.create", { name: "launch" });
  await page.addInitScript(
    (script) => window.addEventListener("load", () => new Function(script)()),
    openLinkScript("unframed://project/launch"),
  );
  await openCanvas(page, agent);
  await expect(page.locator("[data-canvas-project='launch'] .tl-canvas")).toBeVisible();
  await expect(activeTab(page)).toHaveText("launch");
});

test("a link to a missing project, page or shapes says so and leaves the canvas as it was", async ({ page, agent }) => {
  await openCanvas(page, agent);
  await openLink(page, "unframed://project/nowhere");
  await expect(toast(page, "That project is not on this computer.")).toBeVisible();
  await expect(activeTab(page)).toHaveText("default");
  await expect(page.locator("[data-canvas-project='default'] .tl-canvas")).toBeVisible();

  await openLink(page, "unframed://project/default/page/gone");
  await expect(toast(page, "That page is not in this project.")).toBeVisible();
  await openLink(page, "unframed://project/default/shapes/gone1,gone2");
  await expect(toast(page, "Those shapes are not in this project.")).toBeVisible();
  await openLink(page, "unframed://project/default/shapes/sample-scene,gone");
  await expect(toast(page, "Some of those shapes are not in this project.")).toBeVisible();
  await expect(toolbar(page).getByTestId("selection-hint")).toHaveText("1 selected");
  await page.evaluate(() => window.dispatchEvent(new CustomEvent("unframed:open-link", { detail: "unframed://project/Not A Slug" })));
  await expect(toast(page, "That link is not an Unframed link.")).toBeVisible();
  await expect(page.locator("[data-canvas-project='default'] .tl-canvas")).toBeVisible();
});

test("a link to a page or shapes missing from another project goes back to the tab that was open", async ({ page, agent }) => {
  await (await agent.rpc()).call("projects.create", { name: "elsewhere" });
  await openCanvas(page, agent);
  await openLink(page, "unframed://project/elsewhere/page/gone");
  await expect(toast(page, "That page is not in this project.")).toBeVisible();
  await expect(activeTab(page)).toHaveText("default");
  await expect(page.locator("[data-slot=top-bar] [role=tab]", { hasText: "elsewhere" })).toHaveCount(0);

  await openLink(page, "unframed://project/elsewhere/shapes/gone1,gone2");
  await expect(toast(page, "Those shapes are not in this project.")).toBeVisible();
  await expect(activeTab(page)).toHaveText("default");
  await expect(page.locator("[data-canvas-project='default'] .tl-canvas")).toBeVisible();
});
