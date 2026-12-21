import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { Locator, Page } from "@playwright/test";
import { expect, test } from "./fixtures.ts";
import { clickShape } from "./generation.ts";
import { putShapes, screenShapes, withRepository } from "./screenHarness.ts";

const clearsToolbar = (toolbar: Locator, popup: Locator) =>
  expect
    .poll(async () => {
      const [bar, opened] = await Promise.all([toolbar.boundingBox(), popup.boundingBox()]);
      return Math.round(opened!.y - (bar!.y + bar!.height));
    })
    .toBeGreaterThanOrEqual(4);

const frameOf = (page: Page, shapeId: string) => page.frameLocator(`[data-screen-of="${shapeId}"] iframe[data-screen-frame]`);

test("Record API responses on a Screen counts the real answers its pages get, and Save writes a mock file that answers the Screen once the backend is gone; Discard writes nothing", async ({ page }) => {
  await withRepository(page, {}, async (engine, project) => {
    const [first] = await screenShapes(engine, project);
    await putShapes(engine, project, [{ ...first, props: { ...first.props, route: "/shop", w: 640, h: 480 } }]);
    const rpc = await engine.rpc();
    const [instance] = (await rpc.call("instances.list", { project })).instances;
    await rpc.close();
    const file = join(instance!.worktree, ".unframed/mocks/recorded.mock.js");
    const frame = frameOf(page, first.id);
    const toolbar = page.getByTestId("selection-toolbar");
    await clickShape(page, first.id);
    await expect(page.locator(`[data-screen-of="${first.id}"] iframe[data-screen-frame]`)).toHaveAttribute("data-interactive", "true");
    await expect(frame.locator("#shop-count")).toHaveText("2 products", { timeout: 30_000 });

    await toolbar.getByRole("button", { name: "Record API responses" }).click();
    const recording = toolbar.getByTestId("screen-recording-responses");
    await expect(recording).toHaveText("3 responses", { timeout: 30_000 });
    await expect(recording).toBeFocused();
    await recording.click();
    const popup = page.getByRole("dialog", { name: "Save the recorded responses" });
    await expect(popup).toContainText("as .unframed/mocks/recorded.mock.js, so its Screens answer without the backend. Bodies stay on this computer, and credentials are left out.");
    await popup.getByRole("button", { name: "Save as mock file" }).click();
    await expect(page.getByText("Saved 3 responses to .unframed/mocks/recorded.mock.js")).toBeVisible();
    await expect(toolbar.getByRole("button", { name: "Record API responses" })).toBeVisible();
    const source = await readFile(file, "utf8");
    expect(source).toContain('http.get("/api/products/:id"');
    expect(source).not.toContain("secret-token-123");
    expect(source).not.toContain("tok-ABC-999");

    await writeFile(join(instance!.worktree, "backend-down"), "");
    await toolbar.getByRole("button", { name: "Reset", exact: true }).click();
    await expect(frame.locator("#shop-names")).toHaveText("Lamp, Chair", { timeout: 30_000 });
    await expect(frame.locator("#shop-price")).toHaveText("30");

    await toolbar.getByRole("button", { name: "Record API responses" }).click();
    await expect(frame.locator("#shop-count")).toHaveText("Backend down", { timeout: 30_000 });
    await expect(recording).not.toHaveText("0 responses");
    await recording.click();
    await popup.getByRole("button", { name: "Discard" }).click();
    await expect(toolbar.getByRole("button", { name: "Record API responses" })).toBeFocused();
    expect(await readFile(file, "utf8")).toBe(source);
  });
});

test("Saving a recording keeps a recorded.mock.js another worktree holds as its own, and the saved message names that worktree", async ({ page }) => {
  await withRepository(page, {}, async (engine, project) => {
    const [first] = await screenShapes(engine, project);
    await putShapes(engine, project, [{ ...first, props: { ...first.props, route: "/shop", w: 640, h: 480 } }]);
    const rpc = await engine.rpc();
    const other = await rpc.call("instances.create", { project, branch: "hand-kept" });
    await rpc.close();
    const own = "unframed.mock(() => {});\n";
    await mkdir(join(other.worktree, ".unframed/mocks"), { recursive: true });
    await writeFile(join(other.worktree, ".unframed/mocks/recorded.mock.js"), own);
    const frame = frameOf(page, first.id);
    const toolbar = page.getByTestId("selection-toolbar");
    await clickShape(page, first.id);
    await expect(frame.locator("#shop-count")).toHaveText("2 products", { timeout: 30_000 });
    await toolbar.getByRole("button", { name: "Record API responses" }).click();
    const recording = toolbar.getByTestId("screen-recording-responses");
    await expect(recording).toHaveText("3 responses", { timeout: 30_000 });
    await recording.click();
    await page.getByRole("dialog", { name: "Save the recorded responses" }).getByRole("button", { name: "Save as mock file" }).click();
    await expect(page.getByText("Saved 3 responses to .unframed/mocks/recorded.mock.js")).toBeVisible();
    await expect(page.getByText("Kept your own recorded.mock.js in hand-kept.")).toBeVisible();
    expect(await readFile(join(other.worktree, ".unframed/mocks/recorded.mock.js"), "utf8")).toBe(own);
  });
});

test("The recorded responses popover says how to record when nothing is recorded yet, and names the first few other origins with the rest behind Show all", async ({ page }) => {
  await withRepository(page, {}, async (engine, project) => {
    const [first] = await screenShapes(engine, project);
    await putShapes(engine, project, [{ ...first, props: { ...first.props, route: "/page-text", w: 640, h: 480 } }]);
    const toolbar = page.getByTestId("selection-toolbar");
    await clickShape(page, first.id);
    const iframe = page.locator(`[data-screen-of="${first.id}"] iframe[data-screen-frame]`);
    await expect(iframe).toHaveAttribute("data-interactive", "true");
    await toolbar.getByTestId("screen-viewport").click();
    await clearsToolbar(toolbar, page.getByRole("menu"));
    await page.keyboard.press("Escape");
    await toolbar.getByTestId("screen-branch").click();
    await clearsToolbar(toolbar, page.getByRole("menu"));
    await page.getByRole("menuitem", { name: "New branch and worktree…" }).click();
    await clearsToolbar(toolbar, page.getByTestId("screen-branch-panel"));
    await page.keyboard.press("Escape");
    await expect(page.getByTestId("screen-branch-panel")).toHaveCount(0);
    await toolbar.getByRole("button", { name: "Record API responses" }).click();
    const recording = toolbar.getByTestId("screen-recording-responses");
    await expect(recording).toHaveText("0 responses");
    await recording.click();
    const popup = page.getByRole("dialog", { name: "Save the recorded responses" });
    const save = popup.getByRole("button", { name: "Save as mock file" });
    await expect(save).toBeDisabled();
    await clearsToolbar(toolbar, popup);
    await expect(save).toHaveAccessibleDescription("Load or use the Screen to record responses.");

    const origins = Array.from({ length: 30 }, (_, at) => `https://cdn${at}.example.com`);
    const postOrigins = async () => {
      const frame = await (await iframe.elementHandle())!.contentFrame();
      await frame!.evaluate(
        (urls) => fetch("/__unframed/mocks/record", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(urls.map((url) => ({ method: "GET", url: `${url}/x.json`, other: true }))) }),
        origins,
      );
    };
    await postOrigins();
    const note = popup.getByTestId("recording-other-origins");
    await expect(note).toContainText(`Not recorded, from 30 other origins: ${origins.slice(0, 3).join(", ")} and 27 more.`);
    await expect(note).not.toContainText(origins[3]!);
    await popup.getByRole("button", { name: "Show all" }).click();
    await expect(note).toContainText(`${origins.slice(0, 20).join(", ")} and 10 more, not listed.`);
    await expect(note).not.toContainText(origins[20]!);
    await expect(popup.getByRole("button", { name: "Show fewer" })).toHaveAttribute("aria-expanded", "true");
    await expect(save).toBeDisabled();
    await popup.getByRole("button", { name: "Discard" }).click();

    await toolbar.getByRole("button", { name: "Record API responses" }).click();
    await expect(recording).toHaveText("0 responses");
    await expect(iframe).toHaveAttribute("data-interactive", "true");
    await postOrigins();
    await recording.click();
    await expect(note).toContainText("and 27 more.");
    await expect(popup.getByRole("button", { name: "Show all" })).toHaveAttribute("aria-expanded", "false");
    await popup.getByRole("button", { name: "Discard" }).click();
  });
});
