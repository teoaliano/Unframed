import { expect, test } from "./fixtures.ts";
import { clickShape } from "./generation.ts";
import { putShapes, screenShapes, screensStarted, withRepository } from "./screenHarness.ts";

test("a sign-in one Screen keeps in localStorage holds in the branch's other Screens and stays out of another branch's Screen, and a sign-out reaches a page open on another Screen's port as a storage event", async ({ page }) => {
  await withRepository(page, {}, async (engine, project) => {
    const rpc = await engine.rpc();
    const other = await rpc.call("instances.create", { project });
    const [first] = await screenShapes(engine, project);
    const size = { w: 640, h: 480 };
    const second = { ...first, id: "shape:second", index: "a2V", x: first.x + 720, props: { ...first.props, route: "/token", ...size } };
    const theirs = { ...first, id: "shape:theirs", index: "a3V", x: first.x + 1440, props: { ...first.props, instance: other.id, title: other.branch, route: "/token", ...size } };
    await putShapes(engine, project, [{ ...first, props: { ...first.props, route: "/token?login", ...size } }, second, theirs]);
    await expect.poll(async () => (await rpc.call("instances.status", { project, id: other.id })).state, { timeout: 60_000 }).toBe("live");
    await rpc.close();
    await screensStarted(page);
    await page.keyboard.press("Shift+1");
    const frameOf = (id: string) => page.frameLocator(`[data-screen-of="${id}"] iframe[data-screen-frame]`);

    await clickShape(page, first.id);
    await expect(frameOf(first.id).locator("#token")).toHaveText("signed-in-token", { timeout: 30_000 });
    await clickShape(page, theirs.id);
    await expect(frameOf(theirs.id).locator("#token")).toHaveText("signed out", { timeout: 30_000 });
    await clickShape(page, second.id);
    await expect(frameOf(second.id).locator("#token")).toHaveText("signed-in-token", { timeout: 30_000 });

    const secondSrc = (await page.locator(`[data-screen-of="${second.id}"] iframe[data-screen-frame]`).getAttribute("src"))!;
    const open = await page.context().newPage();
    try {
      await open.goto(secondSrc);
      await expect(open.locator("#token")).toHaveText("signed-in-token");
      await clickShape(page, first.id);
      await frameOf(first.id).locator("#sign-out").dispatchEvent("click");
      await expect(open.locator("#heard")).toHaveText("token=null");
      await expect(open.locator("#token")).toHaveText("signed out");
      await expect(frameOf(first.id).locator("#heard")).toHaveText("nothing");
    } finally {
      await open.close();
    }
  });
});
