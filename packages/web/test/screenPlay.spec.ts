import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { Locator, Page } from "@playwright/test";
import { git } from "../../engine/test/gitRepos.ts";
import { prepareReactApp } from "../../engine/test/reactFixture.ts";
import { clickShape } from "./generation.ts";
import { putShapes, screenShapes, withRepository } from "./screenHarness.ts";
import { expect, test } from "./fixtures.ts";

const PLAYABLE_APP = `import { useState } from "react";

export default function App() {
  const [open, setOpen] = useState(false);
  const [added, setAdded] = useState(() => Number(localStorage.getItem("added") ?? 0));
  const add = () => {
    localStorage.setItem("added", String(added + 1));
    setAdded(added + 1);
  };
  return (
    <main>
      <h1>Agent</h1>
      <button onClick={() => setOpen(true)}>Open</button>
      {open && <p id="opened">Opened</p>}
      <input aria-label="Query" />
      <button onClick={add}>Add</button>
      <p id="added">Added {added}</p>
    </main>
  );
}
`;

const prepare = async (root: string) => {
  await prepareReactApp(root);
  await writeFile(join(root, "src", "App.jsx"), PLAYABLE_APP);
  git(root, "commit", "-qam", "playable app");
};

const frameOf = (page: Page, id: string) => page.locator(`[data-screen-of="${id}"] iframe[data-screen-frame]`);

const pointOn = async (page: Page, id: string, target: Locator) => {
  const frame = frameOf(page, id);
  const outer = (await frame.boundingBox())!;
  const scale = outer.width / (await frame.evaluate((element) => (element as HTMLElement).offsetWidth));
  const inner = await target.evaluate((element) => element.getBoundingClientRect().toJSON() as { x: number; y: number; width: number; height: number });
  return { x: outer.x + (inner.x + inner.width / 2) * scale, y: outer.y + (inner.y + inner.height / 2) * scale };
};

const showScreen = async (page: Page, project: string, engine: Parameters<typeof screenShapes>[0], held: object = {}) => {
  const [first] = await screenShapes(engine, project);
  await putShapes(engine, project, [{ ...first, props: { ...first.props, route: "/react", w: 800, h: 500, ...held } }]);
  await clickShape(page, first.id);
  const frame = page.frameLocator(`[data-screen-of="${first.id}"] iframe[data-screen-frame]`);
  await expect(frame.getByRole("heading", { name: "Agent" })).toBeVisible({ timeout: 30_000 });
  await expect(page.locator(`[data-testid=screen][id="${first.id}"]`)).toHaveAttribute("data-painted", "true");
  return { id: first.id as string, frame };
};

test("a selected Screen shows its app without taking clicks, Enter plays it and Escape stops playing", async ({ page }) => {
  await withRepository(
    page,
    {},
    async (engine, project) => {
      const { id, frame } = await showScreen(page, project, engine);
      const screen = page.locator(`[data-testid=screen][id="${id}"]`);
      await expect(frameOf(page, id)).toHaveCSS("pointer-events", "none");
      await expect(frameOf(page, id)).not.toHaveAttribute("data-interactive", "true");

      const button = await pointOn(page, id, frame.getByRole("button", { name: "Open" }));
      await page.mouse.click(button.x, button.y);
      await page.waitForTimeout(500);
      await expect(frame.getByText("Opened")).toHaveCount(0);
      await expect(page.getByTestId("screen-frame-play")).toBeVisible();

      await page.keyboard.press("Enter");
      await expect(screen).toHaveAttribute("data-playing", "true");
      await expect(frameOf(page, id)).toHaveAttribute("data-interactive", "true", { timeout: 10_000 });
      await expect(page.getByTestId("screen-play-route")).toHaveText("/react");
      await page.mouse.click(button.x, button.y);
      await expect(frame.getByText("Opened")).toBeVisible();

      await page.keyboard.press("Escape");
      await expect(screen).not.toHaveAttribute("data-playing", "true");
      await expect(frameOf(page, id)).toHaveCSS("pointer-events", "none");
      await expect(page.getByTestId("screen-frame-play")).toBeVisible();
      await expect(frame.getByText("Opened")).toBeVisible();

      await page.getByTestId("screen-frame-play").click();
      await expect(screen).toHaveAttribute("data-playing", "true");
      await page.getByTestId("screen-stop-play").click();
      await expect(screen).not.toHaveAttribute("data-playing", "true");
    },
    prepare,
  );
});

test("leaving play keeps the page's state, so the Screen comes back in it when its app loads again", async ({ page }) => {
  await withRepository(
    page,
    {},
    async (engine, project) => {
      const { id, frame } = await showScreen(page, project, engine);
      await page.keyboard.press("Enter");
      await expect(frameOf(page, id)).toHaveAttribute("data-interactive", "true", { timeout: 10_000 });
      await frame.getByRole("textbox", { name: "Query" }).fill("fox");
      await page.keyboard.press("Escape");
      await expect(page.locator(`[data-testid=screen][id="${id}"]`)).not.toHaveAttribute("data-playing", "true");
      await expect.poll(async () => (await screenShapes(engine, project))[0].props.route, { timeout: 10_000 }).toMatch(/^\/react\?__unframed_restore=s_[0-9a-f]{32}$/);
      await expect(frame.getByRole("textbox", { name: "Query" })).toHaveValue("fox");

      await page.reload();
      await clickShape(page, id);
      await expect(frame.getByRole("textbox", { name: "Query" })).toHaveValue("fox", { timeout: 30_000 });
    },
    prepare,
  );
});

test("a kept state takes the place of the Screen's steps, so a load does not replay them on top of it", async ({ page }) => {
  await withRepository(
    page,
    {},
    async (engine, project) => {
      const { id, frame } = await showScreen(page, project, engine, { state: "one item added", steps: [{ action: "click", target: { role: "button", name: "Add" } }] });
      await expect(frame.getByText("Added 1")).toBeVisible({ timeout: 30_000 });
      await page.keyboard.press("Enter");
      await expect(frameOf(page, id)).toHaveAttribute("data-interactive", "true", { timeout: 10_000 });
      await frame.getByRole("textbox", { name: "Query" }).fill("fox");
      await page.keyboard.press("Escape");
      await expect.poll(async () => (await screenShapes(engine, project))[0].props.route, { timeout: 10_000 }).toMatch(/^\/react\?__unframed_restore=s_[0-9a-f]{32}$/);
      expect((await screenShapes(engine, project))[0].props.steps ?? []).toEqual([]);

      await page.reload();
      await clickShape(page, id);
      await expect(frame.getByRole("textbox", { name: "Query" })).toHaveValue("fox", { timeout: 30_000 });
      await page.waitForTimeout(1000);
      await expect(frame.getByText("Added 1")).toBeVisible();
    },
    prepare,
  );
});

test("playing a Screen and staying put changes nothing about its route", async ({ page }) => {
  await withRepository(
    page,
    {},
    async (engine, project) => {
      const { id } = await showScreen(page, project, engine);
      await page.keyboard.press("Enter");
      await expect(frameOf(page, id)).toHaveAttribute("data-interactive", "true", { timeout: 10_000 });
      await page.keyboard.press("Escape");
      await expect(page.locator(`[data-testid=screen][id="${id}"]`)).not.toHaveAttribute("data-playing", "true");
      await page.waitForTimeout(1000);
      expect((await screenShapes(engine, project))[0].props.route).toBe("/react");
    },
    prepare,
  );
});
