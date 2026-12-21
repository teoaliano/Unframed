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
    await screensStarted(page, engine, project);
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

test("a sign-in a page writes as a property reaches the branch's other Screens, its localStorage still behaves as the browser's own, and a parked Screen pictured afterwards shows it signed in", async ({ page }) => {
  test.setTimeout(180_000);
  await withRepository(page, { UNFRAMED_TEST_RENDERER: undefined }, async (engine, project) => {
    const [first] = await screenShapes(engine, project);
    const size = { w: 640, h: 480 };
    const second = { ...first, id: "shape:second", index: "a2V", x: first.x + 720, props: { ...first.props, route: "/token", ...size } };
    await putShapes(engine, project, [{ ...first, props: { ...first.props, route: "/token", ...size } }, second]);
    await screensStarted(page, engine, project);
    await page.keyboard.press("Shift+1");
    const frameOf = (id: string) => page.frameLocator(`[data-screen-of="${id}"] iframe[data-screen-frame]`);

    await clickShape(page, first.id);
    await expect(frameOf(first.id).locator("#token")).toHaveText("signed out", { timeout: 30_000 });
    const behaves = await frameOf(first.id)
      .locator("body")
      .evaluate(() => {
        const storage = localStorage as Storage & Record<string, string>;
        storage.token = "property-token";
        const { getItem, key } = storage;
        return {
          same: storage === window.localStorage && storage.getItem === storage.getItem,
          isStorage: storage instanceof Storage,
          keys: Object.keys(storage),
          read: Storage.prototype.getItem.call(storage, "token"),
          length: storage.length,
          property: storage.token,
          has: "token" in storage,
          own: storage.hasOwnProperty("token") && Object.prototype.hasOwnProperty.call(storage, "token"),
          json: JSON.stringify(storage),
          spread: { ...storage },
          takenOff: [getItem.call(storage, "token"), key.call(storage, 0)],
        };
      });
    expect(behaves).toEqual({
      same: true,
      isStorage: true,
      keys: ["token"],
      read: "property-token",
      length: 1,
      property: "property-token",
      has: true,
      own: true,
      json: '{"token":"property-token"}',
      spread: { token: "property-token" },
      takenOff: ["property-token", "token"],
    });

    await clickShape(page, second.id);
    await expect(frameOf(second.id).locator("#token")).toHaveText("property-token", { timeout: 30_000 });
    const open = await page.context().newPage();
    try {
      await open.goto((await page.locator(`[data-screen-of="${second.id}"] iframe[data-screen-frame]`).getAttribute("src"))!);
      await expect(open.locator("#token")).toHaveText("property-token");
      await open.evaluate(() => addEventListener("storage", (event) => ((window as any).heardArea = event.storageArea === localStorage)));
      await clickShape(page, first.id);
      await frameOf(first.id)
        .locator("body")
        .evaluate(() => {
          delete (localStorage as Storage & Record<string, string>).token;
        });
      await expect(open.locator("#heard")).toHaveText("token=null");
      expect(await open.evaluate(() => (window as any).heardArea)).toBe(true);
    } finally {
      await open.close();
    }
    await frameOf(first.id)
      .locator("body")
      .evaluate(() => {
        (localStorage as Storage & Record<string, string>).token = "parked-token";
      });

    const parked = { ...first, id: "shape:parked", index: "a3V", x: first.x + 1440, props: { ...first.props, route: "/token?parked", ...size } };
    await putShapes(engine, project, [parked]);
    await expect.poll(async () => (await screenShapes(engine, project)).find((shape) => shape.id === parked.id)?.props.picture as string | undefined, { timeout: 60_000 }).toBeDefined();
    const key = (await screenShapes(engine, project)).find((shape) => shape.id === parked.id)!.props.picture as string;
    expect(await page.evaluate(([name, picture]) => fetch(`/api/pictures/${name}/${picture}.html`).then((response) => response.text()), [project, key])).toContain("parked-token");
    await expect(page.locator(`[id="${parked.id}"]`)).toHaveAttribute("data-picture", key);
  });
});
