import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { Locator, Page } from "@playwright/test";
import { PICTURE_TOO_BIG, SCREEN_GAP } from "@unframed/domain";
import { expect, test } from "./fixtures.ts";
import { clickShape, selectGroup } from "./generation.ts";
import { putShapes, quickZoomIn, screenShapes, withRepository, zoomOn } from "./screenHarness.ts";

const IDS = ["shape:tier-a", "shape:tier-b", "shape:tier-c"];
const MORE = [...IDS, "shape:tier-d", "shape:tier-e"];

const screenOf = (page: Page, id: string) => page.locator(`[data-shape-id="${id}"] [data-testid=screen]`);

const putBusyScreens = async (page: Page, engine: Parameters<Parameters<typeof withRepository>[2]>[0], project: string, ids: ReadonlyArray<string> = IDS, route = (index: number) => `/busy?n=${index}`) => {
  await expect(page.locator("[data-testid=screen]").first()).toHaveAttribute("data-picture", /^[a-f0-9]{40}$/, { timeout: 30_000 });
  const [first] = await screenShapes(engine, project);
  const unpictured = Object.fromEntries(Object.entries(first.props).filter(([key]) => key !== "picture"));
  await putShapes(engine, project, [
    { ...first, x: -2000, y: -2000 },
    ...ids.map((id, index) => ({ ...first, id, index: `a${index + 5}`, x: (index % 3) * 440, y: Math.floor(index / 3) * 340, props: { ...unpictured, route: route(index), w: 390, h: 300 } })),
  ]);
  await page.mouse.click(60, 300);
  await page.keyboard.press("Shift+1");
  for (const id of ids) await expect(screenOf(page, id)).toHaveAttribute("data-picture", /^[a-f0-9]{40}$/, { timeout: 60_000 });
};

const frameOf = (page: Page, id: string) => page.locator(`[data-screen-of="${id}"] iframe[data-screen-frame]`);

const mark = (page: Page, id: string) => page.frameLocator(`[data-screen-of="${id}"] iframe[data-screen-frame]`).locator("body").evaluate((_, id) => ((window as any).__kept = id), id);

const marked = (page: Page, id: string) => page.frameLocator(`[data-screen-of="${id}"] iframe[data-screen-frame]`).locator("body").evaluate(() => (window as any).__kept as string | undefined);

const openFrames = (page: Page) => page.locator("iframe[data-screen-frame]:not([data-parked])").count();

test("only the selected Screen runs live; the last ones stay parked, come back with no reload, and Escape parks with a fresh capture", async ({ page }) => {
  await withRepository(page, { UNFRAMED_TEST_RENDERER: "ok" }, async (engine, project) => {
    await putBusyScreens(page, engine, project);
    await expect(page.locator("iframe[data-screen-frame]")).toHaveCount(0);
    const [a, b, c] = IDS as [string, string, string];

    await clickShape(page, a);
    await expect(screenOf(page, a)).toHaveAttribute("data-painted", "true", { timeout: 30_000 });
    await expect(screenOf(page, a)).toHaveAttribute("data-tier", "live");
    await page.frameLocator(`[data-screen-of="${a}"] iframe[data-screen-frame]`).locator("body").evaluate(() => ((window as any).__kept = true));

    await clickShape(page, b);
    await expect(screenOf(page, b)).toHaveAttribute("data-painted", "true", { timeout: 30_000 });
    await expect(screenOf(page, a)).toHaveAttribute("data-tier", "parked");
    await expect(page.locator(`[data-screen-of="${a}"] iframe[data-screen-frame]`)).toHaveAttribute("data-parked", "true");
    await expect.poll(() => openFrames(page)).toBe(1);

    await clickShape(page, c);
    await expect(screenOf(page, c)).toHaveAttribute("data-painted", "true", { timeout: 30_000 });
    await expect.poll(() => openFrames(page)).toBe(1);
    await expect(page.locator("iframe[data-screen-frame]")).toHaveCount(3);

    await clickShape(page, a);
    await expect(screenOf(page, a)).toHaveAttribute("data-painted", "true", { timeout: 2000 });
    expect(await page.frameLocator(`[data-screen-of="${a}"] iframe[data-screen-frame]`).locator("body").evaluate(() => (window as any).__kept === true)).toBe(true);
    await expect.poll(() => openFrames(page)).toBe(1);

    const before = await screenOf(page, a).getAttribute("data-picture");
    await page.frameLocator(`[data-screen-of="${a}"] iframe[data-screen-frame]`).locator("body").evaluate(() => {
      document.getElementById("bar")!.textContent = "Changed in the live Screen";
    });
    await page.keyboard.press("Escape");
    await expect(screenOf(page, a)).toHaveAttribute("data-tier", "parked");
    await expect(screenOf(page, a)).not.toHaveAttribute("data-painted", "true");
    await expect(screenOf(page, a)).not.toHaveAttribute("data-picture", before!, { timeout: 30_000 });
    await expect.poll(() => openFrames(page)).toBe(0);
  });
});

const watchLeaving = (page: Page, id: string) =>
  page.evaluate((id) => {
    const seen: Array<{ frame: boolean; picture: string | null; tier: string | null }> = [];
    (window as any).__leaving = seen;
    const tick = () => {
      const host = document.querySelector<HTMLElement>(`[data-screen-of="${id}"]`);
      const card = document.querySelector(`[data-shape-id="${id}"] [data-testid=screen]`);
      const frame = host !== null && getComputedStyle(host).visibility === "visible" && host.querySelector("iframe[data-screen-frame]:not([data-parked])") !== null;
      seen.push({ frame, picture: card?.getAttribute("data-picture") ?? null, tier: card?.getAttribute("data-tier") ?? null });
      if (card?.getAttribute("data-tier") !== "parked") requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  }, id);

const pageCopyText = (page: Page, project: string, key: string) => page.evaluate(({ project, key }) => fetch(`/api/pictures/${encodeURIComponent(project)}/${key}.html`).then((response) => response.text()), { project, key });

test("leaving a live Screen keeps its frame in view until the picture of what it showed has landed", async ({ page }) => {
  await withRepository(page, { UNFRAMED_TEST_RENDERER: "ok" }, async (engine, project) => {
    const [a] = IDS as [string];
    await putBusyScreens(page, engine, project, [a], () => "/app");
    await clickShape(page, a);
    await expect(screenOf(page, a)).toHaveAttribute("data-painted", "true", { timeout: 30_000 });
    await page.waitForTimeout(1500);
    const before = await screenOf(page, a).getAttribute("data-picture");
    await page.frameLocator(`[data-screen-of="${a}"] iframe[data-screen-frame]`).locator("body").evaluate(() => {
      const box = document.getElementById("search-box") as HTMLInputElement;
      box.value = "Typed before leaving";
      box.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await watchLeaving(page, a);
    await page.keyboard.press("Escape");
    await expect(screenOf(page, a)).toHaveAttribute("data-tier", "parked", { timeout: 10_000 });
    const seen = (await page.evaluate(() => (window as any).__leaving)) as Array<{ frame: boolean; picture: string | null; tier: string | null }>;
    expect(seen.some((sample) => sample.tier === "demoting" && sample.frame)).toBe(true);
    expect(seen.filter((sample) => !sample.frame && sample.picture === before)).toEqual([]);
    const after = seen.at(-1)!.picture!;
    expect(after).not.toBe(before);
    expect(await pageCopyText(page, project, after)).toContain("Typed before leaving");
  });
});

const canvasColour = (page: Page, project: string, html: string) =>
  page.evaluate(
    async ({ project, html }) => {
      const src = new DOMParser().parseFromString(html, "text/html").querySelector('img[data-uf-stand-in="canvas"]')?.getAttribute("src");
      if (src === null || src === undefined) return undefined;
      const bitmap = await createImageBitmap(await (await fetch(`/api/pictures/${encodeURIComponent(project)}/${src}`)).blob());
      const canvas = new OffscreenCanvas(bitmap.width, bitmap.height);
      const context = canvas.getContext("2d")!;
      context.drawImage(bitmap, 0, 0);
      return Array.from(context.getImageData(Math.floor(bitmap.width / 2), Math.floor(bitmap.height / 2), 1, 1).data.slice(0, 3));
    },
    { project, html },
  );

test("a live Screen keeps its picture current when its page changes inside a shadow root and on a canvas, with no Escape", async ({ page }) => {
  await withRepository(page, { UNFRAMED_TEST_RENDERER: "ok" }, async (engine, project) => {
    const [a] = IDS as [string];
    await putBusyScreens(page, engine, project, [a], () => "/shadow-canvas");
    await clickShape(page, a);
    await expect(screenOf(page, a)).toHaveAttribute("data-painted", "true", { timeout: 30_000 });
    const copy = async () => {
      const key = await screenOf(page, a).getAttribute("data-picture");
      return key === null ? "" : pageCopyText(page, project, key);
    };
    await expect.poll(copy, { timeout: 15_000 }).toContain("Count 0");
    expect(await canvasColour(page, project, await copy())).toEqual([255, 0, 0]);
    await page.frameLocator(`[data-screen-of="${a}"] iframe[data-screen-frame]`).locator("body").evaluate(() => (document.getElementById("bump") as HTMLButtonElement).click());
    await expect.poll(copy, { timeout: 15_000 }).toContain("Count 1");
    expect(await canvasColour(page, project, await copy())).toEqual([0, 0, 255]);
    const frame = page.frameLocator(`[data-screen-of="${a}"] iframe[data-screen-frame]`).locator("body");
    const drawn = async () => (await canvasColour(page, project, await copy())) ?? [];
    await frame.evaluate(() => {
      (window as any).paint("rgb(0, 255, 0)");
      window.dispatchEvent(new Event("resize"));
    });
    await expect.poll(drawn, { timeout: 15_000 }).toEqual([0, 255, 0]);
    await frame.evaluate(() => {
      (window as any).paint("rgb(255, 255, 0)");
      document.fonts.dispatchEvent(new Event("loadingdone"));
    });
    await expect.poll(drawn, { timeout: 15_000 }).toEqual([255, 255, 0]);
    await expect(screenOf(page, a)).toHaveAttribute("data-tier", "live");
  });
});

test("a live Screen whose text changes every moment writes one picture at most every five seconds while it stays live", async ({ page }) => {
  await withRepository(page, { UNFRAMED_TEST_RENDERER: "ok" }, async (engine, project) => {
    const [a] = IDS as [string];
    await putBusyScreens(page, engine, project, [a], () => "/ticking");
    const before = await screenOf(page, a).getAttribute("data-picture");
    await page.evaluate((id) => {
      const seen = new Set<string>();
      (window as any).__pictures = seen;
      const card = document.querySelector(`[data-shape-id="${id}"] [data-testid=screen]`)!;
      new MutationObserver(() => seen.add(card.getAttribute("data-picture") ?? "")).observe(card, { attributes: true, attributeFilter: ["data-picture"] });
    }, a);
    await clickShape(page, a);
    await expect(screenOf(page, a)).toHaveAttribute("data-painted", "true", { timeout: 30_000 });
    await expect(screenOf(page, a)).not.toHaveAttribute("data-picture", before!, { timeout: 10_000 });
    await page.waitForTimeout(7000);
    const seen = (await page.evaluate(() => [...(window as any).__pictures])) as string[];
    expect(seen.length).toBeGreaterThanOrEqual(2);
    expect(seen.length).toBeLessThanOrEqual(3);
    expect(await pageCopyText(page, project, seen.at(-1)!)).toMatch(/Tick \d+/);
  });
});

test("a live Screen whose page never stops moving keeps its picture when it is let go, so the canvas doesn't swap in a frozen moment of it", async ({ page }) => {
  await withRepository(page, { UNFRAMED_TEST_RENDERER: "ok" }, async (engine, project) => {
    const [a] = IDS as [string];
    await putBusyScreens(page, engine, project, [a], () => "/restless");
    await expect(screenOf(page, a)).toHaveAttribute("data-picture", /^[a-f0-9]{40}$/, { timeout: 30_000 });
    const before = (await screenOf(page, a).getAttribute("data-picture"))!;
    await clickShape(page, a);
    await expect(screenOf(page, a)).toHaveAttribute("data-painted", "true", { timeout: 30_000 });
    await page.waitForTimeout(2500);
    await page.keyboard.press("Escape");
    await expect(screenOf(page, a)).toHaveAttribute("data-tier", "parked", { timeout: 10_000 });
    await page.waitForTimeout(1500);
    await expect(screenOf(page, a)).toHaveAttribute("data-picture", before);
  });
});

test("a live Screen that draws with WebGL keeps its drawing in the picture it leaves", async ({ page }) => {
  await withRepository(page, { UNFRAMED_TEST_RENDERER: "ok" }, async (engine, project) => {
    const [a] = IDS as [string];
    await putBusyScreens(page, engine, project, [a], () => "/webgl");
    await clickShape(page, a);
    await expect(screenOf(page, a)).toHaveAttribute("data-painted", "true", { timeout: 30_000 });
    await page.keyboard.press("Escape");
    await expect(screenOf(page, a)).toHaveAttribute("data-tier", "parked", { timeout: 10_000 });
    const key = (await screenOf(page, a).getAttribute("data-picture"))!;
    const html = await pageCopyText(page, project, key);
    const part = /<img[^>]*src="parts\/([0-9a-f]{40}\.png)"/.exec(html)?.[1];
    expect(part).toBeDefined();
    const pixel = await page.evaluate(
      async ({ project, part }) => {
        const image = new Image();
        image.src = `/api/pictures/${encodeURIComponent(project)}/parts/${part}`;
        await image.decode();
        const canvas = document.createElement("canvas");
        canvas.width = image.naturalWidth;
        canvas.height = image.naturalHeight;
        const context = canvas.getContext("2d")!;
        context.drawImage(image, 0, 0);
        return Array.from(context.getImageData(100, 50, 1, 1).data);
      },
      { project, part: part! },
    );
    expect(pixel[0]).toBe(0);
    expect(Math.abs(pixel[1]! - 128)).toBeLessThanOrEqual(1);
    expect(pixel[2]).toBe(255);
    expect(pixel[3]).toBe(255);
  });
});

test("a duplicated Screen shows the original's picture at once", async ({ page }) => {
  await withRepository(page, { UNFRAMED_TEST_RENDERER: "ok" }, async (engine, project) => {
    await putBusyScreens(page, engine, project);
    const [a] = IDS as [string];
    const picture = await screenOf(page, a).getAttribute("data-picture");
    await clickShape(page, a);
    const before = await page.locator("[data-testid=screen]").count();
    await page.keyboard.press("ControlOrMeta+d");
    await expect(page.locator("[data-testid=screen]")).toHaveCount(before + 1, { timeout: 2000 });
    const shown = await page.evaluate(
      ({ picture, original }) =>
        [...document.querySelectorAll<HTMLElement>(`[data-testid=screen][data-picture="${picture}"]`)]
          .filter((element) => element.closest("[data-shape-id]")?.getAttribute("data-shape-id") !== original)
          .map((element) => element.querySelector<HTMLImageElement>("img[data-testid=screen-snapshot]")?.src ?? ""),
      { picture, original: a },
    );
    expect(shown).toHaveLength(1);
    expect(shown[0]).toContain(picture);
  });
});

test("a duplicated Screen lands the Screens' gap to the right of the original", async ({ page }) => {
  await withRepository(page, {}, async (engine, project) => {
    const [first] = await screenShapes(engine, project);
    await clickShape(page, first.id);
    await expect(screenOf(page, first.id)).toHaveAttribute("data-painted", "true", { timeout: 30_000 });
    await page.keyboard.press("ControlOrMeta+d");
    await expect.poll(async () => (await screenShapes(engine, project)).length).toBe(2);
    const copy = (await screenShapes(engine, project)).find((shape) => shape.id !== first.id)!;
    expect(copy.x).toBe(first.x + first.props.w + SCREEN_GAP);
    expect(copy.y).toBe(first.y);
  });
});

test("switching back to a board shows every visible Screen's picture in its first frame", async ({ page }) => {
  await withRepository(page, { UNFRAMED_TEST_RENDERER: "ok" }, async (engine, project) => {
    await putBusyScreens(page, engine, project);
    await page.waitForTimeout(500);
    await page.locator("[role=tab][data-project='default']").click();
    await expect(page.locator(`[data-canvas-project="${project}"]`)).toHaveCount(0);
    await page.evaluate(() => {
      const seen: Array<{ screens: number; pictured: number; placeholders: number }> = [];
      const check = () => {
        const screens = [...document.querySelectorAll<HTMLElement>("[data-testid=screen][data-picture]")];
        if (screens.length > 0) {
          const pictured = screens.filter((screen) => screen.querySelector("img[data-testid=screen-snapshot]") !== null).length;
          seen.push({ screens: screens.length, pictured, placeholders: document.querySelectorAll("[data-testid=screen-placeholder]").length });
          return;
        }
        requestAnimationFrame(check);
      };
      requestAnimationFrame(check);
      (window as any).__firstFrame = () => seen[0];
    });
    await page.locator(`[role=tab][data-project='${project}']`).click();
    await expect.poll(() => page.evaluate(() => (window as any).__firstFrame())).toBeTruthy();
    const first = await page.evaluate(() => (window as any).__firstFrame());
    expect(first.pictured).toBe(first.screens);
    expect(first.placeholders).toBe(0);
    await expect
      .poll(() =>
        page.evaluate(() =>
          [...document.querySelectorAll<HTMLImageElement>("[data-testid=screen][data-picture] img[data-testid=screen-snapshot]")].every((image) => image.complete && image.naturalWidth > 0),
        ),
      )
      .toBe(true);
    await expect(page.locator("iframe[data-screen-frame]")).toHaveCount(0);
  });
});

test("switching back to a board shows the page copies in view in its first frame, with no rebuild", async ({ page }) => {
  await withRepository(page, { UNFRAMED_TEST_RENDERER: "ok" }, async (engine, project) => {
    await putBusyScreens(page, engine, project);
    const [a] = IDS as [string];
    await zoomOn(page, screenOf(page, a), /^page$/, -60);
    await expect(screenOf(page, a).locator("[data-testid=screen-page-copy]")).toHaveAttribute("data-built", "true", { timeout: 10_000 });
    const inView = () =>
      page.evaluate(() => {
        (window as any).__builtInView = () =>
          [...document.querySelectorAll<HTMLElement>("[data-testid=screen-page-copy][data-built=true]")]
            .filter((copy) => {
              const box = copy.getBoundingClientRect();
              return box.right > 0 && box.bottom > 0 && box.left < innerWidth && box.top < innerHeight;
            })
            .map((copy) => copy.closest("[data-shape-id]")!.getAttribute("data-shape-id"))
            .sort();
        return (window as any).__builtInView() as string[];
      });
    const built = await inView();
    expect(built).toContain(a);
    await page.locator("[role=tab][data-project='default']").click();
    await expect(page.locator(`[data-canvas-project="${project}"]`)).toHaveCount(0);
    await page.evaluate(() => {
      const seen: string[][] = [];
      const check = () => {
        if (document.querySelector("[data-testid=screen][data-picture]") !== null) {
          seen.push((window as any).__builtInView());
          return;
        }
        requestAnimationFrame(check);
      };
      requestAnimationFrame(check);
      (window as any).__firstFrame = () => seen[0];
    });
    await page.locator(`[role=tab][data-project='${project}']`).click();
    await expect.poll(() => page.evaluate(() => (window as any).__firstFrame())).toBeTruthy();
    expect(await page.evaluate(() => (window as any).__firstFrame())).toEqual(built);
  });
});

test("a board opened zoomed out asks only for the pictures its zoom gives", async ({ page }) => {
  await withRepository(page, { UNFRAMED_TEST_RENDERER: "ok" }, async (engine, project) => {
    await putBusyScreens(page, engine, project);
    await page.reload();
    await expect(page.locator(`[data-canvas-project="${project}"] .tl-canvas`)).toBeVisible();
    for (const id of IDS) await expect(screenOf(page, id)).toHaveAttribute("data-level", "tiny", { timeout: 10_000 });
    await expect(screenOf(page, IDS[0]!).locator("img[data-testid=screen-snapshot]")).toHaveAttribute("src", /\.w128\.png$/);
    await page.waitForTimeout(500);
    const keys = await Promise.all(IDS.map((id) => screenOf(page, id).getAttribute("data-picture")));
    const fetched = await page.evaluate((keys) => performance.getEntriesByType("resource").map((entry) => entry.name).filter((name) => keys.some((key) => key !== null && name.includes(key))), keys);
    expect(fetched.length).toBeGreaterThan(0);
    expect(fetched.filter((name) => !name.endsWith(".w128.png"))).toEqual([]);
  });
});

test("a quick zoom in raises small Screens to their larger picture before the camera stops", async ({ page }) => {
  await withRepository(page, { UNFRAMED_TEST_RENDERER: "ok" }, async (engine, project) => {
    await putBusyScreens(page, engine, project);
    await page.reload();
    await expect(page.locator(`[data-canvas-project="${project}"] .tl-canvas`)).toBeVisible();
    for (const id of IDS) await expect(screenOf(page, id)).toHaveAttribute("data-level", "tiny", { timeout: 10_000 });
    await page.waitForTimeout(500);
    const seen = await quickZoomIn(page, screenOf(page, IDS[0]!));
    expect(seen.levels.some((level) => level !== "tiny")).toBe(true);
    expect(seen.raised).toBeDefined();
    expect(seen.raised!).toBeLessThan(seen.last);
  });
});

test("a board whose Screens in view all have pictures opens with no starting cover, even with their dev server stopped", async ({ page }) => {
  await withRepository(page, { UNFRAMED_TEST_RENDERER: "ok" }, async (engine, project) => {
    await putBusyScreens(page, engine, project);
    await expect(page.locator("[data-testid=screen]:not([data-picture])")).toHaveCount(0, { timeout: 60_000 });
    const [first] = await screenShapes(engine, project);
    const rpc = await engine.rpc();
    try {
      await rpc.call("instances.stop", { project, id: first.props.instance });
      await expect.poll(async () => (await rpc.call("instances.status", { project, id: first.props.instance })).state, { timeout: 30_000 }).toBe("stopped");
    } finally {
      await rpc.close();
    }
    await page.addInitScript(() => {
      (window as any).__covered = false;
      new MutationObserver(() => {
        if (document.querySelector("[data-testid=screens-starting]") !== null) (window as any).__covered = true;
      }).observe(document, { subtree: true, childList: true });
    });
    await page.reload();
    await expect(page.locator(`[data-canvas-project="${project}"] .tl-canvas`)).toBeVisible();
    for (const id of IDS) await expect(screenOf(page, id).locator("img[data-testid=screen-snapshot]")).toBeVisible();
    await page.waitForTimeout(4000);
    expect(await page.evaluate(() => (window as any).__covered)).toBe(false);
  });
});

test("selecting a pictured Screen whose dev server is stopped keeps its picture in view and marks the start in a corner", async ({ page }) => {
  await withRepository(page, { UNFRAMED_TEST_RENDERER: "ok", FAKE_DEV_LISTEN_DELAY_MS: "3000" }, async (engine, project) => {
    const [a] = IDS as [string];
    await putBusyScreens(page, engine, project, [a]);
    const [first] = await screenShapes(engine, project);
    const rpc = await engine.rpc();
    try {
      await rpc.call("instances.stop", { project, id: first.props.instance });
      await expect.poll(async () => (await rpc.call("instances.status", { project, id: first.props.instance })).state, { timeout: 30_000 }).toBe("stopped");
    } finally {
      await rpc.close();
    }
    await clickShape(page, a);
    const overlay = screenOf(page, a).getByTestId("screen-overlay");
    await expect(overlay).toHaveAttribute("data-overlay", "progress", { timeout: 10_000 });
    await expect(overlay).toHaveAttribute("data-compact", "true");
    await expect(overlay).toHaveText("Starting the dev server…");
    await expect(screenOf(page, a).locator("img[data-testid=screen-snapshot]")).toBeVisible();
    const box = (await screenOf(page, a).boundingBox())!;
    const badge = (await overlay.boundingBox())!;
    expect(badge.x).toBeGreaterThanOrEqual(box.x);
    expect(badge.x + badge.width).toBeLessThanOrEqual(box.x + box.width);
    expect(badge.y).toBeGreaterThanOrEqual(box.y);
    expect(badge.y + badge.height).toBeLessThan(box.y + box.height / 2);
    await expect(screenOf(page, a)).toHaveAttribute("data-painted", "true", { timeout: 30_000 });
  });
});

test("an agent's edit to a Screen just out of view waits to warm it until it comes into view, then it goes live", async ({ page }) => {
  await withRepository(page, { UNFRAMED_TEST_RENDERER: "ok" }, async (engine, project) => {
    const [first] = await screenShapes(engine, project);
    const screen = screenOf(page, first.id);
    await expect(screen).toHaveAttribute("data-picture", /^[a-f0-9]{40}$/, { timeout: 30_000 });
    const box = (await screen.boundingBox())!;
    const viewport = page.viewportSize()!;
    await page.mouse.move(viewport.width / 2, viewport.height / 2);
    const shift = box.x + box.width + 40;
    for (let moved = 0; moved < shift; moved += 100) await page.mouse.wheel(Math.min(100, shift - moved), 0);
    await expect.poll(() => screen.boundingBox()).toBeNull();
    const rpc = await engine.rpc();
    const instance = await rpc.call("instances.status", { project, id: first.props.instance });
    await rpc.close();
    await writeFile(join(instance.worktree, "src", "pages", "pricing.html"), "<h1>Pricing</h1>\n");
    await page.waitForTimeout(3000);
    await expect(screen).toHaveAttribute("data-tier", /^(picture|snapshot)$/);
    await expect(page.locator(`[data-screen-of="${first.id}"]`)).toHaveCount(0);
    for (let moved = 0; moved < shift; moved += 100) await page.mouse.wheel(-Math.min(100, shift - moved), 0);
    await expect(screen).toHaveAttribute("data-tier", "live", { timeout: 30_000 });
    await expect(screen).toHaveAttribute("data-painted", "true");
  });
});

test("an agent's change in a worktree whose server the memory budget stopped leaves that server stopped, and selecting its Screen starts it again", async ({ page }) => {
  await withRepository(page, { GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1", GIT_AUTHOR_NAME: "Person", GIT_AUTHOR_EMAIL: "person@example.com", GIT_COMMITTER_NAME: "Person", GIT_COMMITTER_EMAIL: "person@example.com", UNFRAMED_TEST_RENDERER: "ok", UNFRAMED_TEST_INSTANCE_BUDGET_BYTES: "1", UNFRAMED_TEST_INSTANCE_SAMPLE_MS: "200" }, async (engine, project) => {
    const [first] = await screenShapes(engine, project);
    await expect(screenOf(page, first.id)).toHaveAttribute("data-picture", /^[a-f0-9]{40}$/, { timeout: 30_000 });
    const rpc = await engine.rpc();
    try {
      const made = await rpc.call("instances.create", { project, branch: "try/other" });
      const other = { ...first, id: "shape:other", x: first.x + first.props.w + 80, props: { ...first.props, instance: made.id, title: made.branch } };
      await putShapes(engine, project, [other]);
      const state = async (id: string) => (await rpc.call("instances.status", { project, id })).state;
      await expect(screenOf(page, other.id)).toHaveAttribute("data-picture", /^[a-f0-9]{40}$/, { timeout: 60_000 });
      await page.mouse.click(60, 300);
      await page.keyboard.press("Shift+1");
      for (const id of [first.id, other.id]) await expect(screenOf(page, id)).toBeInViewport({ ratio: 1 });
      await clickShape(page, first.id);
      await expect(screenOf(page, first.id)).toHaveAttribute("data-painted", "true", { timeout: 30_000 });
      await page.keyboard.press("Escape");
      await clickShape(page, other.id);
      await expect(screenOf(page, other.id)).toHaveAttribute("data-painted", "true", { timeout: 30_000 });
      await expect.poll(() => state(first.props.instance), { timeout: 30_000 }).toBe("stopped");
      await page.keyboard.press("Escape");
      await expect(screenOf(page, other.id)).toHaveAttribute("data-tier", "parked");

      const worktree = (await rpc.call("instances.status", { project, id: first.props.instance })).worktree;
      await writeFile(join(worktree, "src", "pages", "agent.html"), "<h1>Written by an agent</h1>\n");
      await rpc.call("instances.gitAction", { project, id: first.props.instance, action: "commit" });
      await expect.poll(async () => (await rpc.call("instances.status", { project, id: first.props.instance })).changes).toBeGreaterThan(0);
      await page.waitForTimeout(3000);
      expect(await state(first.props.instance)).toBe("stopped");
      expect(await state(made.id)).toBe("live");
      await expect(screenOf(page, first.id)).not.toHaveAttribute("data-tier", /^(live|warming)$/);

      await clickShape(page, first.id);
      await expect(screenOf(page, first.id)).toHaveAttribute("data-painted", "true", { timeout: 30_000 });
      expect(await state(first.props.instance)).toBe("live");
    } finally {
      await rpc.close();
    }
  });
});

test("the frame pool stops measuring Screens once nothing moves, and places the live Screen again when the camera pans", async ({ page }) => {
  await page.addInitScript(() => {
    const measure = Element.prototype.getBoundingClientRect;
    (window as any).__slotReads = 0;
    Element.prototype.getBoundingClientRect = function (this: Element) {
      if (this.hasAttribute("data-screen-slot")) (window as any).__slotReads++;
      return measure.call(this);
    };
  });
  await withRepository(page, {}, async (engine, project) => {
    const [first] = await screenShapes(engine, project);
    await clickShape(page, first.id);
    const screen = screenOf(page, first.id);
    await expect(screen).toHaveAttribute("data-painted", "true", { timeout: 30_000 });
    const reads = () => page.evaluate(() => (window as any).__slotReads as number);
    await page.waitForTimeout(1000);
    const before = await reads();
    await page.waitForTimeout(1000);
    expect(await reads()).toBe(before);
    await page.mouse.move(20, 20);
    for (let step = 0; step < 5; step++) await page.mouse.wheel(60, 0);
    await expect.poll(reads).toBeGreaterThan(before);
    const host = page.locator(`[data-screen-of="${first.id}"]`);
    await expect
      .poll(async () => {
        const card = (await screen.boundingBox())!;
        const placed = (await host.boundingBox())!;
        return Math.abs(card.x - placed.x) <= 2 && Math.abs(card.y - placed.y) <= 2;
      })
      .toBe(true);
  });
});

test("a Screen whose page is too big to picture says so on its card when it is let go, until a picture lands again", async ({ page }) => {
  await withRepository(page, { UNFRAMED_TEST_RENDERER: "ok" }, async (engine, project) => {
    const [first] = await screenShapes(engine, project);
    const screen = screenOf(page, first.id);
    await expect(screen).toHaveAttribute("data-picture", /^[a-f0-9]{40}$/, { timeout: 30_000 });
    await putShapes(engine, project, [{ ...first, props: { ...first.props, route: "/huge", w: 640, h: 400 } }]);
    await clickShape(page, first.id);
    await expect(page.frameLocator(`[data-screen-of="${first.id}"] iframe[data-screen-frame]`).locator("#huge")).toHaveText("Huge page", { timeout: 30_000 });
    await expect(screen).toHaveAttribute("data-painted", "true", { timeout: 30_000 });
    await expect(screen.getByTestId("screen-picture-note")).toHaveCount(0);
    await page.keyboard.press("Escape");
    await expect(screen.getByTestId("screen-picture-note")).toHaveText(PICTURE_TOO_BIG, { timeout: 30_000 });
    await expect(screen).toHaveAttribute("data-tier", "parked");
    await page.keyboard.press("Minus");
    await page.keyboard.press("Minus");
    await expect.poll(async () => (await screen.boundingBox())?.width ?? Infinity).toBeLessThan(640 * 0.6);
    await expect.poll(async () => (await screen.getByTestId("screen-picture-note").boundingBox())?.height ?? 0).toBeGreaterThanOrEqual(16);
    const note = (await screen.getByTestId("screen-picture-note").boundingBox())!;
    const card = (await screen.boundingBox())!;
    expect(note.x + note.width).toBeLessThanOrEqual(card.x + card.width);
  });
});

const rowAt = async (page: Page, x: number, y: number, width: number): Promise<Array<[number, number, number]>> => {
  const png = await page.screenshot({ clip: { x, y, width, height: 1 } });
  return page.evaluate(async (base64) => {
    const bitmap = await createImageBitmap(new Blob([Uint8Array.from(atob(base64), (char) => char.charCodeAt(0))], { type: "image/png" }));
    const context = new OffscreenCanvas(bitmap.width, 1).getContext("2d")!;
    context.drawImage(bitmap, 0, 0);
    const data = context.getImageData(0, 0, bitmap.width, 1).data;
    return Array.from({ length: bitmap.width }, (_, at) => [data[at * 4]!, data[at * 4 + 1]!, data[at * 4 + 2]!] as [number, number, number]);
  }, png.toString("base64"));
};

const pixelAt = async (page: Page, x: number, y: number): Promise<[number, number, number]> => (await rowAt(page, Math.round(x), Math.round(y), 1))[0]!;

const zoomInAt = async (page: Page, target: Locator, width: number, at: { x: number; y: number }) => {
  await page.mouse.move(at.x, at.y);
  await page.keyboard.down("Control");
  for (let step = 0; step < 40 && ((await target.boundingBox())?.width ?? 0) < width; step++) {
    await page.mouse.wheel(0, -40);
    await page.waitForTimeout(60);
  }
  await page.keyboard.up("Control");
};

const colourOf = (page: Page, element: Locator): Promise<[number, number, number]> =>
  element.evaluate((node) => {
    const context = new OffscreenCanvas(1, 1).getContext("2d")!;
    context.fillStyle = getComputedStyle(node).color;
    context.fillRect(0, 0, 1, 1);
    const [r, g, b] = context.getImageData(0, 0, 1, 1).data;
    return [r!, g!, b!] as [number, number, number];
  });

const contrast = (a: [number, number, number], b: [number, number, number]) => {
  const luminance = (rgb: [number, number, number]) => {
    const [r, g, b] = rgb.map((channel) => {
      const c = channel / 255;
      return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
    }) as [number, number, number];
    return 0.2126 * r + 0.7152 * g + 0.0722 * b;
  };
  const [light, dark] = [luminance(a), luminance(b)].sort((x, y) => y - x) as [number, number];
  return (light + 0.05) / (dark + 0.05);
};

const distance = (a: [number, number, number], b: [number, number, number]) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);

const brightness = ([r, g, b]: [number, number, number]) => (r + g + b) / 3;

test("in dark mode the too-big-to-picture note reads at 4.5:1 over a white page picture", async ({ page }) => {
  await page.emulateMedia({ colorScheme: "dark" });
  await withRepository(page, { UNFRAMED_TEST_RENDERER: "ok" }, async (engine, project) => {
    const [first] = await screenShapes(engine, project);
    const screen = screenOf(page, first.id);
    await expect(screen).toHaveAttribute("data-picture", /^[a-f0-9]{40}$/, { timeout: 30_000 });
    await putShapes(engine, project, [{ ...first, props: { ...first.props, route: "/huge", w: 640, h: 400 } }]);
    await clickShape(page, first.id);
    await expect(page.frameLocator(`[data-screen-of="${first.id}"] iframe[data-screen-frame]`).locator("#huge")).toHaveText("Huge page", { timeout: 30_000 });
    await expect(screen).toHaveAttribute("data-painted", "true", { timeout: 30_000 });
    await page.keyboard.press("Escape");
    const note = screen.getByTestId("screen-picture-note");
    await expect(note).toHaveText(PICTURE_TOO_BIG, { timeout: 30_000 });
    await page.waitForTimeout(300);
    const box = (await note.boundingBox())!;
    const ground = await pixelAt(page, box.x + 2, box.y + box.height / 2);
    expect(brightness(await pixelAt(page, box.x + box.width / 2, box.y - 12))).toBeGreaterThan(200);
    expect(contrast(await colourOf(page, note), ground)).toBeGreaterThanOrEqual(4.5);
  });
});

test("a Screen inside a group is clipped to the group's rounded corner, live and as a card, and to a square one while the group is selected", async ({ page }) => {
  await page.emulateMedia({ colorScheme: "dark" });
  await withRepository(page, { UNFRAMED_TEST_RENDERER: "ok" }, async (engine, project) => {
    const [first] = await screenShapes(engine, project);
    const group = { id: "shape:clip-group", typeName: "shape", type: "frame", x: 0, y: 0, rotation: 0, index: "a8", parentId: "page:page", isLocked: false, opacity: 1, props: { w: 600, h: 400, name: "clip", color: "black" }, meta: {} };
    await putShapes(engine, project, [group, { ...first, parentId: group.id, x: 100, y: 100, props: { ...first.props, w: 640, h: 400 } }]);
    await page.mouse.click(5, 300);
    await page.keyboard.press("Shift+1");
    const screen = screenOf(page, first.id);
    await expect(screen).toHaveAttribute("data-picture", /^[a-f0-9]{40}$/, { timeout: 30_000 });
    const frame = page.locator(`[data-shape-id="${group.id}"] [data-testid=group-frame]`);
    const zoomIntoCorner = async () => {
      const fitted = (await frame.boundingBox())!;
      await zoomInAt(page, frame, group.props.w * 2.5, { x: fitted.x + fitted.width - 40, y: fitted.y + fitted.height - 40 });
      await page.waitForTimeout(300);
      const box = (await frame.boundingBox())!;
      const zoom = box.width / group.props.w;
      expect(zoom).toBeGreaterThanOrEqual(2.5);
      return {
        corner: { x: box.x + box.width - 3 * zoom, y: box.y + box.height - 3 * zoom },
        inside: { x: box.x + box.width - 20 * zoom, y: box.y + box.height - 20 * zoom },
        outside: { x: box.x + box.width + 6 * zoom, y: box.y + box.height - 60 * zoom },
      };
    };
    const shade = async (at: { x: number; y: number }) => brightness(await pixelAt(page, at.x, at.y));

    const { corner, inside, outside } = await zoomIntoCorner();
    await expect.poll(() => shade(inside)).toBeGreaterThan(200);
    await expect.poll(() => shade(corner)).toBeLessThan(128);

    await clickShape(page, first.id);
    await expect(screen).toHaveAttribute("data-painted", "true", { timeout: 30_000 });
    await expect(page.locator(`[data-screen-of="${first.id}"]`)).toHaveCSS("visibility", "visible");
    await expect.poll(() => shade(inside)).toBeGreaterThan(200);
    await expect.poll(() => shade(outside)).toBeLessThan(128);
    await expect.poll(() => shade(corner)).toBeLessThan(128);

    await page.keyboard.press("Escape");
    await expect(screen).toHaveAttribute("data-tier", "parked");
    await page.keyboard.press("Shift+1");
    await page.waitForTimeout(300);
    await selectGroup(page, group.id);
    await expect(frame).toHaveAttribute("data-selected", "true");
    const square = await zoomIntoCorner();
    await expect.poll(() => shade(square.corner)).toBeGreaterThan(200);
  });
});

test("a brush dragged across a live Screen paints over its frame", async ({ page }) => {
  await withRepository(page, { UNFRAMED_TEST_RENDERER: "ok" }, async (engine, project) => {
    const [first] = await screenShapes(engine, project);
    const screen = screenOf(page, first.id);
    await expect(screen).toHaveAttribute("data-picture", /^[a-f0-9]{40}$/, { timeout: 30_000 });
    await page.mouse.click(5, 300);
    await page.keyboard.press("Shift+1");
    await clickShape(page, first.id);
    await expect(screen).toHaveAttribute("data-painted", "true", { timeout: 30_000 });
    await expect(page.locator(`[data-screen-of="${first.id}"]`)).toHaveCSS("visibility", "visible");
    await page.mouse.move(5, 300);
    let box = (await screen.boundingBox())!;
    await expect
      .poll(async () => {
        const [was, now] = [box, (await screen.boundingBox())!];
        box = now;
        return Math.abs(was.x - now.x) + Math.abs(was.width - now.width);
      })
      .toBe(0);
    const probe = { x: box.x + box.width * 0.3, y: box.y + box.height * 0.7 };
    const before = await pixelAt(page, probe.x, probe.y);

    await page.keyboard.down("Shift");
    await page.mouse.move(box.x - 40, box.y + box.height * 0.5);
    await page.mouse.down();
    await page.mouse.move(box.x + box.width * 0.2, box.y + box.height * 0.6, { steps: 4 });
    await page.mouse.move(box.x + box.width * 0.6, box.y + box.height * 0.8, { steps: 4 });
    await expect(screen).toHaveAttribute("data-tier", "live");
    await expect.poll(async () => distance(await pixelAt(page, probe.x, probe.y), before)).toBeGreaterThan(6);
    await page.mouse.up();
    await page.keyboard.up("Shift");
  });
});

for (const scheme of ["light", "dark"] as const) {
  test(`a selected live Screen's edge reads as one outline, zoomed in, in ${scheme} mode`, async ({ page }) => {
    await page.emulateMedia({ colorScheme: scheme });
    await withRepository(page, { UNFRAMED_TEST_RENDERER: "ok" }, async (engine, project) => {
      const [first] = await screenShapes(engine, project);
      const screen = screenOf(page, first.id);
      await expect(screen).toHaveAttribute("data-picture", /^[a-f0-9]{40}$/, { timeout: 30_000 });
      await page.mouse.click(5, 300);
      await page.keyboard.press("Shift+1");
      await clickShape(page, first.id);
      await expect(screen).toHaveAttribute("data-painted", "true", { timeout: 30_000 });
      const fitted = (await screen.boundingBox())!;
      await zoomInAt(page, screen, first.props.w * 4, { x: fitted.x, y: fitted.y + fitted.height / 2 });
      const box = (await screen.boundingBox())!;
      await page.mouse.move(box.x - 40, box.y + box.height / 2);
      await expect(screen).toHaveAttribute("data-tier", "live");
      await expect(page.locator(`[data-screen-of="${first.id}"]`)).toHaveCSS("visibility", "visible");
      await page.waitForTimeout(500);
      const row = await rowAt(page, Math.round(box.x) - 8, Math.round(box.y + box.height / 2), 24);
      const blue = row.map(([r, , b]) => b - r > 60);
      const runs = blue.filter((on, at) => on && !blue[at - 1]).length;
      expect(runs, JSON.stringify(row)).toBe(1);
    });
  });
}

test("a live Screen in a group that turns keeps its picture on its card while its frame is hidden, and shows its live frame again once the group is upright", async ({ page }) => {
  await withRepository(page, { UNFRAMED_TEST_RENDERER: "ok" }, async (engine, project) => {
    const [first] = await screenShapes(engine, project);
    const group = { id: "shape:turning-group", typeName: "shape", type: "frame", x: 0, y: 0, rotation: 0, index: "a8", parentId: "page:page", isLocked: false, opacity: 1, props: { w: 800, h: 600, name: "turning", color: "black" }, meta: {} };
    await putShapes(engine, project, [group, { ...first, parentId: group.id, x: 80, y: 80, props: { ...first.props, w: 640, h: 400 } }]);
    const screen = screenOf(page, first.id);
    const host = page.locator(`[data-screen-of="${first.id}"]`);
    const picture = screen.locator("img[data-testid=screen-snapshot]");
    await expect(screen).toHaveAttribute("data-picture", /^[a-f0-9]{40}$/, { timeout: 30_000 });
    await page.mouse.click(5, 300);
    await page.keyboard.press("Shift+1");
    await clickShape(page, first.id);
    await expect(screen).toHaveAttribute("data-painted", "true", { timeout: 30_000 });
    await expect(host).toHaveCSS("visibility", "visible");
    await expect(picture).toBeHidden();

    await putShapes(engine, project, [{ ...group, rotation: 0.3 }]);
    await expect(host).toHaveCSS("visibility", "hidden");
    await expect(screen).toHaveAttribute("data-tier", "live");
    await expect(screen).not.toHaveAttribute("data-painted", "true");
    await expect(picture).toBeVisible();
    await expect.poll(() => picture.evaluate((image: HTMLImageElement) => image.complete && image.naturalWidth > 0)).toBe(true);

    await page.evaluate((id) => {
      const blank: number[] = [];
      Object.assign(window, { blankScreenFrames: blank });
      const watch = (time: number) => {
        const shown = document.querySelector<HTMLElement>(`[data-screen-of="${id}"]`)?.style.visibility === "visible";
        const pictured = [...document.querySelectorAll<HTMLImageElement>(`[data-shape-id="${id}"] img[data-testid^=screen-snapshot]`)].some((image) => image.complete && image.naturalWidth > 0);
        if (!shown && !pictured) blank.push(time);
        requestAnimationFrame(watch);
      };
      requestAnimationFrame(watch);
    }, first.id);
    await putShapes(engine, project, [{ ...group, rotation: 0 }]);
    await expect(screen).toHaveAttribute("data-painted", "true");
    await expect(host).toHaveCSS("visibility", "visible");
    await expect(picture).toBeHidden();
    expect(await page.evaluate(() => (window as unknown as { blankScreenFrames: number[] }).blankScreenFrames)).toEqual([]);
  });
});

test("a live Screen's upright frame is hidden in the same frame its group turns, so no frame paints it over the turned card", async ({ page }) => {
  await withRepository(page, { UNFRAMED_TEST_RENDERER: "ok" }, async (engine, project) => {
    const [first] = await screenShapes(engine, project);
    const group = { id: "shape:flashing-group", typeName: "shape", type: "frame", x: 0, y: 0, rotation: 0, index: "a8", parentId: "page:page", isLocked: false, opacity: 1, props: { w: 800, h: 600, name: "flashing", color: "black" }, meta: {} };
    await putShapes(engine, project, [group, { ...first, parentId: group.id, x: 80, y: 80, props: { ...first.props, w: 640, h: 400 } }]);
    const screen = screenOf(page, first.id);
    const host = page.locator(`[data-screen-of="${first.id}"]`);
    await expect(screen).toHaveAttribute("data-picture", /^[a-f0-9]{40}$/, { timeout: 30_000 });
    await page.mouse.click(5, 300);
    await page.keyboard.press("Shift+1");
    await clickShape(page, first.id);
    await expect(screen).toHaveAttribute("data-painted", "true", { timeout: 30_000 });
    await expect(host).toHaveCSS("visibility", "visible");
    await page.evaluate((id) => {
      const flashes: number[] = [];
      Object.assign(window, { uprightFlashes: flashes });
      const watch = (time: number) => {
        const card = document.querySelector<HTMLElement>(`.tl-shape[data-shape-id="${id}"]`);
        const turned = card !== null && new DOMMatrix(getComputedStyle(card).transform).b !== 0;
        const shown = document.querySelector<HTMLElement>(`[data-screen-of="${id}"]`)?.style.visibility === "visible";
        if (turned && shown) flashes.push(time);
        requestAnimationFrame(watch);
      };
      requestAnimationFrame(watch);
    }, first.id);
    for (const rotation of [0.3, 0, 0.3, 0]) {
      await putShapes(engine, project, [{ ...group, rotation }]);
      await expect(host).toHaveCSS("visibility", rotation === 0 ? "visible" : "hidden");
    }
    expect(await page.evaluate(() => (window as unknown as { uprightFlashes: number[] }).uprightFlashes)).toEqual([]);
  });
});

test("a live Screen keeps its latest picture loaded under its frame, so the first frame its group turns shows that picture with nothing left to load", async ({ page }) => {
  await withRepository(page, { UNFRAMED_TEST_RENDERER: "ok" }, async (engine, project) => {
    const [first] = await screenShapes(engine, project);
    const group = { id: "shape:repictured-group", typeName: "shape", type: "frame", x: 0, y: 0, rotation: 0, index: "a8", parentId: "page:page", isLocked: false, opacity: 1, props: { w: 800, h: 600, name: "repictured", color: "black" }, meta: {} };
    await putShapes(engine, project, [group, { ...first, parentId: group.id, x: 80, y: 80, props: { ...first.props, w: 640, h: 400 } }]);
    const screen = screenOf(page, first.id);
    const host = page.locator(`[data-screen-of="${first.id}"]`);
    await expect(screen).toHaveAttribute("data-picture", /^[a-f0-9]{40}$/, { timeout: 30_000 });
    await page.mouse.click(5, 300);
    await page.keyboard.press("Shift+1");
    await clickShape(page, first.id);
    await expect(screen).toHaveAttribute("data-painted", "true", { timeout: 30_000 });
    await expect(host).toHaveCSS("visibility", "visible");
    const before = (await screen.getAttribute("data-picture"))!;
    await page.frameLocator(`[data-screen-of="${first.id}"] iframe[data-screen-frame]`).locator("body").evaluate((body) => body.append("Changed while live"));
    await expect(screen).not.toHaveAttribute("data-picture", before, { timeout: 30_000 });
    const kept = screen.locator("img[data-testid=screen-snapshot]");
    const current = (await screen.getAttribute("data-picture"))!;
    await expect(kept).toHaveCount(1);
    await expect(kept).toBeHidden();
    await expect(kept).toHaveAttribute("src", new RegExp(current));
    await expect.poll(() => kept.evaluate((image: HTMLImageElement) => image.complete && image.naturalWidth > 0)).toBe(true);
    await kept.evaluate((image) => Object.assign(image, { keptUnderFrame: true }));

    await page.evaluate((id) => {
      const blank: string[] = [];
      Object.assign(window, { blankTurnFrames: blank });
      const card = document.querySelector<HTMLElement>(`[data-shape-id="${id}"] [data-testid=screen]`)!;
      const check = (when: string) => {
        const host = document.querySelector<HTMLElement>(`[data-screen-of="${id}"]`);
        if (host?.style.visibility === "visible" || card.hasAttribute("data-painted")) return;
        const pictured = [...card.querySelectorAll<HTMLImageElement>("img[data-testid^=screen-snapshot]")].some((image) => image.complete && image.naturalWidth > 0);
        const copied = card.querySelector("[data-testid=screen-page-copy][data-built]") !== null;
        if (!pictured && !copied) blank.push(when);
      };
      new MutationObserver(() => check("mutation")).observe(card, { childList: true, subtree: true, attributes: true });
      const watch = () => {
        check("frame");
        requestAnimationFrame(watch);
      };
      requestAnimationFrame(watch);
    }, first.id);
    await putShapes(engine, project, [{ ...group, rotation: 0.3 }]);
    await expect(host).toHaveCSS("visibility", "hidden");
    await expect(kept).toBeVisible();
    expect(await kept.evaluate((image) => (image as unknown as { keptUnderFrame?: boolean }).keptUnderFrame)).toBe(true);
    await page.waitForTimeout(500);
    expect(await page.evaluate(() => (window as unknown as { blankTurnFrames: string[] }).blankTurnFrames)).toEqual([]);
  });
});

test("a Screen selected while its group is turned settles as its picture instead of warming, and goes live once the group is upright", async ({ page }) => {
  await withRepository(page, { UNFRAMED_TEST_RENDERER: "ok" }, async (engine, project) => {
    const [first] = await screenShapes(engine, project);
    const group = { id: "shape:settling-group", typeName: "shape", type: "frame", x: 0, y: 0, rotation: 0.3, index: "a8", parentId: "page:page", isLocked: false, opacity: 1, props: { w: 800, h: 600, name: "settling", color: "black" }, meta: {} };
    await putShapes(engine, project, [group, { ...first, parentId: group.id, x: 80, y: 80, props: { ...first.props, w: 640, h: 400 } }]);
    const screen = screenOf(page, first.id);
    await expect(screen).toHaveAttribute("data-picture", /^[a-f0-9]{40}$/, { timeout: 30_000 });
    await page.mouse.click(5, 300);
    await page.keyboard.press("Shift+1");
    await screen.evaluate((card) => {
      const tiers: string[] = [];
      Object.assign(window, { turnedTiers: tiers });
      new MutationObserver(() => tiers.push(card.getAttribute("data-tier") ?? "")).observe(card, { attributes: true, attributeFilter: ["data-tier"] });
    });
    await clickShape(page, first.id);
    await page.waitForTimeout(3000);
    await expect(screen).toHaveAttribute("data-tier", /^(picture|snapshot)$/);
    expect(await page.evaluate(() => (window as unknown as { turnedTiers: string[] }).turnedTiers)).not.toContain("warming");
    await expect(page.locator(`[data-screen-of="${first.id}"]`)).toHaveCount(0);

    await putShapes(engine, project, [{ ...group, rotation: 0 }]);
    await expect(screen).toHaveAttribute("data-painted", "true", { timeout: 30_000 });
    await expect(screen).toHaveAttribute("data-tier", "live");
  });
});

test("a brush over a live Screen in a rotated group, whose frame stays hidden, paints no second overlay over the canvas", async ({ page }) => {
  await withRepository(page, { UNFRAMED_TEST_RENDERER: "ok" }, async (engine, project) => {
    const [first] = await screenShapes(engine, project);
    const group = { id: "shape:turned-group", typeName: "shape", type: "frame", x: 0, y: 0, rotation: 0, index: "a8", parentId: "page:page", isLocked: false, opacity: 1, props: { w: 800, h: 600, name: "turned", color: "black" }, meta: {} };
    await putShapes(engine, project, [group, { ...first, parentId: group.id, x: 80, y: 80, props: { ...first.props, w: 640, h: 400 } }]);
    const screen = screenOf(page, first.id);
    await expect(screen).toHaveAttribute("data-picture", /^[a-f0-9]{40}$/, { timeout: 30_000 });
    await page.mouse.click(5, 300);
    await page.keyboard.press("Shift+1");
    await clickShape(page, first.id);
    await expect(screen).toHaveAttribute("data-painted", "true", { timeout: 30_000 });
    await expect(page.locator(`[data-screen-of="${first.id}"]`)).toHaveCSS("visibility", "visible");
    await putShapes(engine, project, [{ ...group, rotation: 0.3 }]);
    await expect(page.locator(`[data-screen-of="${first.id}"]`)).toHaveCSS("visibility", "hidden");
    await expect(screen).toHaveAttribute("data-tier", "live");
    const painted = () =>
      page.evaluate(() => {
        const canvas = document.querySelector<HTMLCanvasElement>("[data-screen-frame-overlays]");
        const context = canvas?.getContext("2d");
        if (!canvas || !context || canvas.width === 0 || canvas.height === 0) return 0;
        const { data } = context.getImageData(0, 0, canvas.width, canvas.height);
        let count = 0;
        for (let at = 3; at < data.length; at += 4) if (data[at]! > 0) count++;
        return count;
      });
    await page.mouse.move(5, 300);
    await page.waitForTimeout(300);
    const box = (await screen.boundingBox())!;
    await page.keyboard.down("Shift");
    await page.mouse.move(5, box.y + box.height * 0.5);
    await page.mouse.down();
    await page.mouse.move(box.x + box.width * 0.5, box.y + box.height * 0.7, { steps: 6 });
    await page.waitForTimeout(200);
    expect(await painted()).toBe(0);
    await page.mouse.up();
    await page.keyboard.up("Shift");
  });
});

test("after the camera pans a live Screen, a brush still paints over the part of its frame that came into view", async ({ page }) => {
  await withRepository(page, { UNFRAMED_TEST_RENDERER: "ok" }, async (engine, project) => {
    const [first] = await screenShapes(engine, project);
    const screen = screenOf(page, first.id);
    await expect(screen).toHaveAttribute("data-picture", /^[a-f0-9]{40}$/, { timeout: 30_000 });
    await page.mouse.click(5, 300);
    await page.keyboard.press("Shift+1");
    await clickShape(page, first.id);
    await expect(screen).toHaveAttribute("data-painted", "true", { timeout: 30_000 });
    await expect(page.locator(`[data-screen-of="${first.id}"]`)).toHaveCSS("visibility", "visible");
    const settled = async () => {
      let box = (await screen.boundingBox())!;
      await expect
        .poll(async () => {
          const [was, now] = [box, (await screen.boundingBox())!];
          box = now;
          return Math.abs(was.x - now.x) + Math.abs(was.width - now.width);
        })
        .toBe(0);
      return box;
    };
    await page.mouse.move(5, 300);
    const was = await settled();
    await page.mouse.move(was.x + was.width / 2, was.y + was.height / 2);
    await page.mouse.wheel(was.width / 5, 0);
    await page.mouse.move(5, 300);
    const box = await settled();
    expect(was.x - box.x).toBeGreaterThan(box.width / 6);
    await expect(screen).toHaveAttribute("data-tier", "live");
    const probe = { x: was.x - 40, y: box.y + box.height * 0.6 };
    const before = await pixelAt(page, probe.x, probe.y);

    await page.keyboard.down("Shift");
    await page.mouse.move(probe.x - 20, box.y + box.height + 20);
    await page.mouse.down();
    await page.mouse.move(probe.x + 60, box.y + box.height * 0.3, { steps: 4 });
    await expect.poll(async () => distance(await pixelAt(page, probe.x, probe.y), before)).toBeGreaterThan(6);
    await page.mouse.up();
    await page.keyboard.up("Shift");
  });
});

test("a Screen large on screen shows a static copy of its page in a closed shadow root, and a small one an image", async ({ page }) => {
  await withRepository(page, { UNFRAMED_TEST_RENDERER: "ok" }, async (engine, project) => {
    await putBusyScreens(page, engine, project);
    const [a] = IDS as [string];
    await zoomOn(page, screenOf(page, a), /^page$/, -60);
    const copy = screenOf(page, a).locator("[data-testid=screen-page-copy]");
    await expect(copy).toHaveAttribute("data-built", "true", { timeout: 10_000 });
    await expect(screenOf(page, a)).toHaveAttribute("data-tier", "snapshot");
    expect(await copy.evaluate((element) => element.shadowRoot)).toBeNull();
    await expect(page.locator("iframe[data-screen-frame]")).toHaveCount(0);
    await zoomOn(page, screenOf(page, a), /^(tiny|small)$/, 60);
    await expect(screenOf(page, a).locator("[data-testid=screen-page-copy]")).toHaveCount(0);
    await expect(screenOf(page, a).locator("img[data-testid=screen-snapshot]")).toHaveAttribute("src", /\.w(128|384)\.png$/);
  });
});

test("a page copy that fails to load leaves the full picture in place, and the next Screen showing that page asks for it again", async ({ page }) => {
  await withRepository(page, { UNFRAMED_TEST_RENDERER: "ok" }, async (engine, project) => {
    const asked: string[] = [];
    let failing = true;
    await page.route("**/api/pictures/**/*.html", (route) => {
      asked.push(route.request().url());
      return failing ? route.fulfill({ status: 500, body: "" }) : route.fallback();
    });
    await putBusyScreens(page, engine, project);
    const [a] = IDS as [string];
    const key = (await screenOf(page, a).getAttribute("data-picture"))!;
    const copies = () => asked.filter((url) => url.endsWith(`/${key}.html`)).length;
    await zoomOn(page, screenOf(page, a), /^page$/, -60);
    await expect.poll(copies).toBe(1);
    await expect(screenOf(page, a).locator("img[data-testid=screen-snapshot]")).toHaveAttribute("src", new RegExp(`/${key}\\.png$`));
    await expect(screenOf(page, a).locator("[data-testid=screen-page-copy]")).toHaveCount(0);
    await page.waitForTimeout(500);
    expect(copies()).toBe(1);

    failing = false;
    const original = (await screenShapes(engine, project)).find((shape) => shape.id === a)!;
    const twin = "shape:tier-twin";
    await putShapes(engine, project, [{ ...original, id: twin, index: "a9", x: original.x, y: original.y + original.props.h + 40 }]);
    await expect(screenOf(page, twin)).toHaveAttribute("data-level", "page", { timeout: 10_000 });
    await expect(screenOf(page, twin).locator("[data-testid=screen-page-copy]")).toHaveAttribute("data-built", "true", { timeout: 10_000 });
    expect(copies()).toBe(2);
    await expect(screenOf(page, a).locator("[data-testid=screen-page-copy]")).toHaveCount(0);
  });
});

test("while the canvas zooms, a page copy stays on screen and the canvas's zoom variable holds still until the camera stops", async ({ page }) => {
  await withRepository(page, { UNFRAMED_TEST_RENDERER: "ok" }, async (engine, project) => {
    await putBusyScreens(page, engine, project);
    const [a] = IDS as [string];
    await zoomOn(page, screenOf(page, a), /^page$/, -60);
    const copy = screenOf(page, a).locator("[data-testid=screen-page-copy]");
    await expect(copy).toHaveAttribute("data-built", "true", { timeout: 10_000 });
    await copy.evaluate((element) => ((element as HTMLElement & { __same?: boolean }).__same = true));
    const variable = () => page.evaluate(() => Number(getComputedStyle(document.querySelector(".tl-container")!).getPropertyValue("--tl-zoom")));
    const before = await variable();
    const box = (await screenOf(page, a).boundingBox())!;
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    const seen = page.evaluate(
      (id) =>
        new Promise<{ scales: number; variables: number; shown: boolean }>((resolve) => {
          const layer = document.querySelector(".tl-html-layer") as HTMLElement;
          const container = document.querySelector(".tl-container")!;
          const scale = () => /scale\(([\d.]+)\)/.exec(layer.style.transform)?.[1];
          const start = scale();
          const scales = new Set<string>();
          const variables = new Set<string>();
          let shown = true;
          const look = () => {
            const now = scale();
            if (now !== start && now !== undefined) {
              scales.add(now);
              variables.add(getComputedStyle(container).getPropertyValue("--tl-zoom"));
              const element = document.querySelector(`[data-shape-id="${id}"] [data-testid=screen-page-copy]`) as (HTMLElement & { __same?: boolean }) | null;
              const style = element === null ? undefined : getComputedStyle(element);
              shown &&= element?.__same === true && style?.contentVisibility === "visible" && style.visibility === "visible" && style.backgroundColor !== "rgba(0, 0, 0, 0)";
              if (scales.size >= 4) {
                resolve({ scales: scales.size, variables: variables.size, shown });
                return;
              }
            }
            requestAnimationFrame(look);
          };
          look();
        }),
      a,
    );
    await page.keyboard.down("Control");
    for (let step = 0; step < 10; step++) {
      await page.mouse.wheel(0, -2);
      await page.waitForTimeout(16);
    }
    await page.keyboard.up("Control");
    expect(await seen).toEqual({ scales: 4, variables: 1, shown: true });
    const settled = await page.evaluate(() => Number(/scale\(([\d.]+)\)/.exec((document.querySelector(".tl-html-layer") as HTMLElement).style.transform)?.[1]));
    await expect.poll(variable).toBeCloseTo(settled, 3);
    expect(settled).not.toBeCloseTo(before, 3);
    expect(await copy.evaluate((element) => (element as HTMLElement & { __same?: boolean }).__same)).toBe(true);
    await expect(copy).toHaveAttribute("data-built", "true");
  });
});

test("a Screen whose picture lost part of its page names what it lost, and one whose picture kept everything says nothing", async ({ page }) => {
  await withRepository(page, { UNFRAMED_TEST_RENDERER: "ok" }, async (engine, project) => {
    const [a, b] = IDS as [string, string];
    await putBusyScreens(page, engine, project, [a, b]);
    const rpc = await engine.rpc();
    try {
      const capture = async (shape: string, text: string, lost: { sheets: string[]; canvases: number; videos: number; frames: number }) => {
        const { key } = (await rpc.call("screens.capture", { project, shape, w: 390, h: 300, html: `<!doctype html><html><head></head><body><p>${text}</p></body></html>`, parts: [], lost })) as { key: string | null };
        await expect(screenOf(page, shape)).toHaveAttribute("data-picture", key!);
      };
      await capture(a, "Lossy", { sheets: ["https://cdn.example.com/theme.css"], canvases: 1, videos: 0, frames: 0 });
      await capture(b, "Whole", { sheets: [], canvases: 0, videos: 0, frames: 0 });
    } finally {
      await rpc.close();
    }
    const note = screenOf(page, a).getByTestId("screen-lost-note");
    await expect(note).toHaveText("This picture is missing 1 stylesheet and 1 canvas.");
    await expect(note).toHaveAttribute("title", "This picture is missing 1 stylesheet and 1 canvas. Stylesheet it could not read: cdn.example.com/theme.css.");
    await expect(note).toBeVisible();
    await page.waitForTimeout(500);
    await expect(screenOf(page, b).getByTestId("screen-lost-note")).toHaveCount(0);
    expect(await note.evaluate((element) => {
      const box = element.getBoundingClientRect();
      return element.contains(document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2));
    })).toBe(true);
    await note.click();
    await expect(screenOf(page, a)).toHaveAttribute("data-tier", "live");
  });
});

test("a Screen's loss note follows the latest capture of the same copy: a stylesheet it lost is no longer named once the page drops it", async ({ page }) => {
  await page.route("http://assets.invalid/**", (route) => route.fulfill({ status: 200, contentType: "text/css", body: "p { color: rgb(200, 0, 0); }" }));
  await withRepository(page, { UNFRAMED_TEST_RENDERER: "ok" }, async (engine, project) => {
    const [a] = IDS as [string];
    await putBusyScreens(page, engine, project, [a], () => "/sheet?assets=http://assets.invalid");
    const screen = screenOf(page, a);
    const note = screen.getByTestId("screen-lost-note");
    await clickShape(page, a);
    await expect(screen).toHaveAttribute("data-painted", "true", { timeout: 30_000 });
    await page.keyboard.press("Escape");
    await expect(note).toHaveText("This picture is missing 1 stylesheet.", { timeout: 30_000 });
    const key = await screen.getAttribute("data-picture");

    await clickShape(page, a);
    await expect(screen).toHaveAttribute("data-tier", "live");
    await page.frameLocator(`[data-screen-of="${a}"] iframe[data-screen-frame]`).locator("body").evaluate(() => document.querySelector("link")!.remove());
    await page.keyboard.press("Escape");
    await expect(screen).toHaveAttribute("data-tier", "parked", { timeout: 30_000 });
    await expect(note).toHaveCount(0, { timeout: 30_000 });
    expect(await screen.getAttribute("data-picture")).toBe(key);

    await page.reload();
    await expect(screen).toHaveAttribute("data-picture", key!, { timeout: 30_000 });
    await page.waitForTimeout(1000);
    await expect(note).toHaveCount(0);
  });
});

test("a page copy that declares a font the canvas uses leaves the canvas's fonts alone and draws with its own", async ({ page }) => {
  await withRepository(page, { UNFRAMED_TEST_RENDERER: "ok" }, async (engine, project) => {
    const [a] = IDS as [string];
    await putBusyScreens(page, engine, project, [a]);
    const font = "url(data:font/woff2;base64,AAAA)";
    const html = [
      "<!doctype html><html><head><style>",
      `@font-face { font-family: -apple-system; src: ${font}; }`,
      `@font-face { font-family: "Brand Sans"; src: ${font}; }`,
      `@font-face { font-family: 'Inline Face'; src: ${font}; }`,
      ":root { --brand: \"Brand Sans\", serif; } h1 { font-family: -apple-system, sans-serif; } p { font-family: var(--brand); }",
      "</style></head><body><h1>System</h1><p>Brand</p><span style=\"font-family: 'Inline Face'\">Inline</span></body></html>",
    ].join("");
    const capture = async (html: string) => {
      const rpc = await engine.rpc();
      try {
        return ((await rpc.call("screens.capture", { project, shape: a, w: 390, h: 300, html, parts: [] })) as { key: string | null }).key;
      } finally {
        await rpc.close();
      }
    };
    const key = await capture(html);
    expect(key).toMatch(/^[a-f0-9]{40}$/);
    await expect(screenOf(page, a)).toHaveAttribute("data-picture", key!);
    await zoomOn(page, screenOf(page, a), /^page$/, -60);
    await expect(screenOf(page, a).locator("[data-testid=screen-page-copy]")).toHaveAttribute("data-built", "true", { timeout: 10_000 });
    const faces = () => page.evaluate(() => [...document.fonts].map((face) => ({ family: face.family.replace(/^["']|["']$/g, ""), status: face.status })));
    const scoped = async () => (await faces()).filter((face) => /^uf-[0-9a-z]+$/.test(face.family) && face.status !== "unloaded").length;
    await expect.poll(scoped, { timeout: 10_000 }).toBe(3);
    const families = (await faces()).map((face) => face.family.toLowerCase());
    expect(families).not.toContain("-apple-system");
    expect(families).not.toContain("brand sans");
    expect(families).not.toContain("inline face");

    const next = await capture(html.replace("</style>", `@font-face { font-family: "Other Face"; src: ${font}; }</style>`).replace("</body>", "<em style=\"font-family: 'Other Face'\">Other</em></body>"));
    expect(next).not.toBe(key);
    await expect(screenOf(page, a)).toHaveAttribute("data-picture", next!);
    await expect.poll(scoped, { timeout: 10_000 }).toBe(4);
  });
});

test("a page copy draws the fonts that font shorthands name through a var() fallback, in a stylesheet and in a style attribute", async ({ page }) => {
  await withRepository(page, { UNFRAMED_TEST_RENDERER: "ok" }, async (engine, project) => {
    const [a] = IDS as [string];
    await putBusyScreens(page, engine, project, [a]);
    const html = [
      "<!doctype html><html><head><style>",
      '@font-face { font-family: "Brand Hand"; src: url(data:font/woff2;base64,AAAA); }',
      '@font-face { font-family: "Inline Hand"; src: url(data:font/woff2;base64,AAAA); }',
      "h2 { font: italic 700 28px/1.2 var(--missing, 'Brand Hand', cursive); }",
      "</style></head><body><h2>Shorthand</h2><p style=\"font: 16px var(--brand, 'Inline Hand')\">Inline</p></body></html>",
    ].join("");
    const rpc = await engine.rpc();
    try {
      const { key } = (await rpc.call("screens.capture", { project, shape: a, w: 390, h: 300, html, parts: [] })) as { key: string | null };
      await expect(screenOf(page, a)).toHaveAttribute("data-picture", key!);
    } finally {
      await rpc.close();
    }
    await zoomOn(page, screenOf(page, a), /^page$/, -60);
    await expect(screenOf(page, a).locator("[data-testid=screen-page-copy]")).toHaveAttribute("data-built", "true", { timeout: 10_000 });
    const used = () => page.evaluate(() => [...document.fonts].filter((face) => /^["']?uf-[0-9a-z]+["']?$/.test(face.family) && face.status !== "unloaded").length);
    await expect.poll(used, { timeout: 10_000 }).toBe(2);
  });
});

test("a page copy's fonts leave the document once the copy is neither prepared nor shown", async ({ page }) => {
  test.setTimeout(180_000);
  await withRepository(page, { UNFRAMED_TEST_RENDERER: "ok" }, async (engine, project) => {
    const [a] = IDS as [string];
    await putBusyScreens(page, engine, project, [a]);
    const pageWith = (name: string) =>
      `<!doctype html><html><head><style>@font-face { font-family: "${name}"; src: url(data:font/woff2;base64,AAAA); } p { font-family: "${name}"; }</style></head><body><p>${name}</p></body></html>`;
    const rpc = await engine.rpc();
    const scopedFaces = () => page.evaluate(() => [...document.fonts].filter((face) => /^["']?uf-[0-9a-z]+["']?$/.test(face.family)).length);
    try {
      const capture = async (name: string) => {
        const { key } = (await rpc.call("screens.capture", { project, shape: a, w: 390, h: 300, html: pageWith(name), parts: [] })) as { key: string | null };
        await expect(screenOf(page, a)).toHaveAttribute("data-picture", key!);
        return key!;
      };
      await capture("Face 0");
      await zoomOn(page, screenOf(page, a), /^page$/, -60);
      const copy = screenOf(page, a).locator("[data-testid=screen-page-copy]");
      await expect(copy).toHaveAttribute("data-built", "true", { timeout: 10_000 });
      for (let index = 1; index <= 52; index++) {
        await capture(`Face ${index}`);
        await expect(copy).toHaveAttribute("data-built", "true", { timeout: 10_000 });
      }
      await expect.poll(scopedFaces, { timeout: 10_000 }).toBe(48);
    } finally {
      await rpc.close();
    }
  });
});

test("a page copy keeps the custom properties its page registers, so transforms that use them still place elements", async ({ page }) => {
  await page.addInitScript(() => {
    const attach = Element.prototype.attachShadow;
    Element.prototype.attachShadow = function (init) {
      const root = attach.call(this, init);
      (this as any).__copyRoot = root;
      return root;
    };
  });
  await withRepository(page, { UNFRAMED_TEST_RENDERER: "ok" }, async (engine, project) => {
    const [a] = IDS as [string];
    await putBusyScreens(page, engine, project, [a]);
    const html = [
      "<!doctype html><html><head><style>",
      '@property --press { syntax: "<number>"; inherits: false; initial-value: 1; }',
      "#moved { position: absolute; left: 0; top: 0; width: 20px; height: 20px; transform: translate(120px, 80px) scale(var(--press)); }",
      "</style></head><body><div id=\"moved\"></div></body></html>",
    ].join("");
    const rpc = await engine.rpc();
    let key: string | null;
    try {
      ({ key } = (await rpc.call("screens.capture", { project, shape: a, w: 390, h: 300, html, parts: [] })) as { key: string | null });
    } finally {
      await rpc.close();
    }
    await expect(screenOf(page, a)).toHaveAttribute("data-picture", key!);
    await zoomOn(page, screenOf(page, a), /^page$/, -60);
    const copy = screenOf(page, a).locator("[data-testid=screen-page-copy]");
    await expect(copy).toHaveAttribute("data-built", "true", { timeout: 10_000 });
    expect(await copy.evaluate((element) => getComputedStyle((element as any).__copyRoot.getElementById("moved")).transform)).toBe("matrix(1, 0, 0, 1, 120, 80)");
  });
});

test("a page copy keeps the page's own layered base styles over the copy's defaults, so its body has no browser margin", async ({ page }) => {
  await page.addInitScript(() => {
    const attach = Element.prototype.attachShadow;
    Element.prototype.attachShadow = function (init) {
      const root = attach.call(this, init);
      (this as any).__copyRoot = root;
      return root;
    };
  });
  await withRepository(page, { UNFRAMED_TEST_RENDERER: "ok" }, async (engine, project) => {
    const [a] = IDS as [string];
    await putBusyScreens(page, engine, project, [a]);
    const html = [
      "<!doctype html><html><head><style>",
      "@layer base { html { line-height: 1.5; color: rgb(10, 20, 30); } body { margin: 0; } }",
      "</style></head><body><p id=\"first\">First</p></body></html>",
    ].join("");
    const rpc = await engine.rpc();
    let key: string | null;
    try {
      ({ key } = (await rpc.call("screens.capture", { project, shape: a, w: 390, h: 300, html, parts: [] })) as { key: string | null });
    } finally {
      await rpc.close();
    }
    await expect(screenOf(page, a)).toHaveAttribute("data-picture", key!);
    await zoomOn(page, screenOf(page, a), /^page$/, -60);
    const copy = screenOf(page, a).locator("[data-testid=screen-page-copy]");
    await expect(copy).toHaveAttribute("data-built", "true", { timeout: 10_000 });
    expect(
      await copy.evaluate((element) => {
        const root = (element as any).__copyRoot as ShadowRoot;
        const body = getComputedStyle(root.querySelector("[data-uf-body]")!);
        const top = getComputedStyle(root.querySelector("[data-uf-html]")!);
        return { margin: body.marginLeft, color: top.color, lineHeight: top.lineHeight };
      }),
    ).toEqual({ margin: "0px", color: "rgb(10, 20, 30)", lineHeight: "24px" });
  });
});

test("a page copy drops event handlers from the page's own root element, so a hostile copy runs nothing in the canvas", async ({ page }) => {
  await page.addInitScript(() => {
    const attach = Element.prototype.attachShadow;
    Element.prototype.attachShadow = function (init) {
      const root = attach.call(this, init);
      (this as any).__copyRoot = root;
      return root;
    };
  });
  await withRepository(page, { UNFRAMED_TEST_RENDERER: "ok" }, async (engine, project) => {
    const [a] = IDS as [string];
    await putBusyScreens(page, engine, project, [a]);
    const html = [
      '<!doctype html><html lang="en" style="animation: uf-hostile 1s" onanimationstart="window.__hostile = true" onclick="window.__hostile = true"><head><style>',
      "@keyframes uf-hostile { from { opacity: 0.5; } to { opacity: 1; } }",
      '</style></head><body onanimationstart="window.__hostile = true"><p>Copy</p></body></html>',
    ].join("");
    const rpc = await engine.rpc();
    let key: string | null;
    try {
      ({ key } = (await rpc.call("screens.capture", { project, shape: a, w: 390, h: 300, html, parts: [] })) as { key: string | null });
    } finally {
      await rpc.close();
    }
    await expect(screenOf(page, a)).toHaveAttribute("data-picture", key!);
    await zoomOn(page, screenOf(page, a), /^page$/, -60);
    const copy = screenOf(page, a).locator("[data-testid=screen-page-copy]");
    await expect(copy).toHaveAttribute("data-built", "true", { timeout: 10_000 });
    await page.waitForTimeout(300);
    expect(
      await copy.evaluate((element) => {
        const top = ((element as any).__copyRoot as ShadowRoot).querySelector("[data-uf-html]")!;
        return { handlers: top.getAttributeNames().filter((name) => name.startsWith("on")), lang: top.getAttribute("lang"), ran: (window as any).__hostile === true };
      }),
    ).toEqual({ handlers: [], lang: "en", ran: false });
  });
});

test("a page copy registers no custom property in the canvas document, and its inheriting ones reach the whole copy", async ({ page }) => {
  await page.addInitScript(() => {
    const attach = Element.prototype.attachShadow;
    Element.prototype.attachShadow = function (init) {
      const root = attach.call(this, init);
      (this as any).__copyRoot = root;
      return root;
    };
  });
  await withRepository(page, { UNFRAMED_TEST_RENDERER: "ok" }, async (engine, project) => {
    const [a] = IDS as [string];
    await putBusyScreens(page, engine, project, [a]);
    const html = [
      "<!doctype html><html><head><style>",
      '@property --uf-test-gap { syntax: "<length>"; inherits: true; initial-value: 7px; }',
      '@property --uf-test-ring { syntax: "<length>"; inherits: false; initial-value: 3px; }',
      "#outer { --uf-test-ring: 9px; } #inner { margin-left: var(--uf-test-gap); padding-left: var(--uf-test-ring); }",
      "</style></head><body><div id=\"outer\"><div id=\"inner\">Inner</div></div></body></html>",
    ].join("");
    const rpc = await engine.rpc();
    let key: string | null;
    try {
      ({ key } = (await rpc.call("screens.capture", { project, shape: a, w: 390, h: 300, html, parts: [] })) as { key: string | null });
    } finally {
      await rpc.close();
    }
    await expect(screenOf(page, a)).toHaveAttribute("data-picture", key!);
    await zoomOn(page, screenOf(page, a), /^page$/, -60);
    const copy = screenOf(page, a).locator("[data-testid=screen-page-copy]");
    await expect(copy).toHaveAttribute("data-built", "true", { timeout: 10_000 });
    expect(
      await copy.evaluate((element) => {
        const inner = getComputedStyle((element as any).__copyRoot.getElementById("inner"));
        return { margin: inner.marginLeft, padding: inner.paddingLeft };
      }),
    ).toEqual({ margin: "7px", padding: "3px" });
    expect(
      await page.evaluate(() => {
        const probe = document.createElement("div");
        probe.style.setProperty("--uf-test-ring", "calc(1px + 1px)");
        document.body.append(probe);
        const values = [getComputedStyle(document.body).getPropertyValue("--uf-test-gap"), getComputedStyle(document.body).getPropertyValue("--uf-test-ring"), getComputedStyle(probe).getPropertyValue("--uf-test-ring")];
        probe.remove();
        return values;
      }),
    ).toEqual(["", "", "calc(1px + 1px)"]);
  });
});

test("a page copy resolves :has() once when it is built, so its sheets hold none and the same elements keep their styles", async ({ page }) => {
  await page.addInitScript(() => {
    const attach = Element.prototype.attachShadow;
    Element.prototype.attachShadow = function (init) {
      const root = attach.call(this, init);
      (this as any).__copyRoot = root;
      return root;
    };
  });
  await withRepository(page, { UNFRAMED_TEST_RENDERER: "ok" }, async (engine, project) => {
    const [a] = IDS as [string];
    await putBusyScreens(page, engine, project, [a]);
    const html = [
      "<!doctype html><html><head><style>",
      ":is(.wrap:has([data-x]) *):is(input) { padding-left: 7px }",
      ".wrap input { padding-left: 2px }",
      '.card:has(> img)::after { content: "x" }',
      "@media screen { .gone:has(video), .card:has(> img) { outline: 3px solid rgb(1, 2, 3) } }",
      "</style></head><body>",
      '<div class="wrap"><span data-x></span><input id="marked"></div>',
      '<div class="wrap"><input id="plain"></div>',
      '<div class="card" id="pictured"><img alt=""></div>',
      '<div class="card" id="bare"><p>No picture</p></div>',
      '<div id="host"><template shadowrootmode="open"><style>.box:has(b) { color: rgb(4, 5, 6) }</style><div class="box" id="inside"><b>Bold</b></div></template></div>',
      "</body></html>",
    ].join("");
    const rpc = await engine.rpc();
    let key: string | null;
    try {
      ({ key } = (await rpc.call("screens.capture", { project, shape: a, w: 390, h: 300, html, parts: [] })) as { key: string | null });
    } finally {
      await rpc.close();
    }
    await expect(screenOf(page, a)).toHaveAttribute("data-picture", key!);
    await zoomOn(page, screenOf(page, a), /^page$/, -60);
    const copy = screenOf(page, a).locator("[data-testid=screen-page-copy]");
    await expect(copy).toHaveAttribute("data-built", "true", { timeout: 10_000 });
    expect(
      await copy.evaluate((element) => {
        const root = (element as any).__copyRoot as ShadowRoot;
        const style = (id: string, pseudo?: string) => getComputedStyle(root.getElementById(id)!, pseudo);
        const inner = root.getElementById("host")!.shadowRoot!;
        const sheets = [...root.adoptedStyleSheets, ...inner.adoptedStyleSheets].flatMap((sheet) => Array.from(sheet.cssRules, (rule) => rule.cssText)).join("\n");
        return {
          marked: style("marked").paddingLeft,
          plain: style("plain").paddingLeft,
          pictured: style("pictured", "::after").content,
          bare: style("bare", "::after").content,
          outlined: style("pictured").outlineColor,
          inside: getComputedStyle(inner.getElementById("inside")!).color,
          has: sheets.includes(":has("),
        };
      }),
    ).toEqual({ marked: "7px", plain: "2px", pictured: '"x"', bare: "none", outlined: "rgb(1, 2, 3)", inside: "rgb(4, 5, 6)", has: false });
  });
});

test("one Screen is live and three stay parked at most: a fifth selection drops the oldest frame", async ({ page }) => {
  await withRepository(page, { UNFRAMED_TEST_RENDERER: "ok" }, async (engine, project) => {
    await putBusyScreens(page, engine, project, MORE);
    for (const id of MORE) {
      await clickShape(page, id);
      await expect(screenOf(page, id)).toHaveAttribute("data-painted", "true", { timeout: 30_000 });
      expect(await page.locator("iframe[data-screen-frame]").count()).toBeLessThanOrEqual(4);
      await expect.poll(() => openFrames(page)).toBe(1);
    }
    await expect(page.locator("iframe[data-screen-frame]")).toHaveCount(4);
    await expect(frameOf(page, MORE[0]!)).toHaveCount(0);
    await expect(screenOf(page, MORE[0]!)).toHaveAttribute("data-tier", /^(picture|snapshot)$/);
    for (const id of MORE.slice(1, 4)) await expect(screenOf(page, id)).toHaveAttribute("data-tier", "parked");
  });
});

test("a Screen's editor tab makes it live and holds it while open, and parked frames survive the editor and a project tab switch with no reload", async ({ page }) => {
  await withRepository(page, { UNFRAMED_TEST_RENDERER: "ok" }, async (engine, project) => {
    await putBusyScreens(page, engine, project);
    const [a, b, c] = IDS as [string, string, string];
    for (const id of [a, b]) {
      await clickShape(page, id);
      await expect(screenOf(page, id)).toHaveAttribute("data-painted", "true", { timeout: 30_000 });
      await mark(page, id);
    }
    await page.keyboard.press("Escape");
    await expect(screenOf(page, b)).toHaveAttribute("data-tier", "parked");

    await page.getByTestId("tab-strip").getByRole("tab", { name: "default", exact: true }).click();
    await expect(page.locator("[data-canvas-project='default']")).toBeVisible();
    await expect(page.locator("iframe[data-screen-frame]")).toHaveCount(2);
    await page.getByTestId("tab-strip").getByRole("tab", { name: "my-app", exact: true }).click();
    await expect(screenOf(page, a)).toHaveAttribute("data-tier", "parked");
    expect([await marked(page, a), await marked(page, b)]).toEqual([a, b]);

    await clickShape(page, c);
    await page.getByTestId("selection-toolbar").getByRole("button", { name: "Editor" }).click();
    await expect(page.getByTestId("screen-preview")).toHaveAttribute("data-painted", "true", { timeout: 30_000 });
    await expect(frameOf(page, c)).not.toHaveAttribute("data-parked", "true");
    expect(await openFrames(page)).toBe(1);
    await mark(page, c);
    await page.waitForTimeout(500);
    await expect(page.getByTestId("screen-preview")).toHaveAttribute("data-painted", "true");

    await page.keyboard.press("Escape");
    await expect(page.getByTestId("artifact-editor")).toHaveCount(0);
    await expect(screenOf(page, c)).toHaveAttribute("data-painted", "true");
    await page.mouse.click(60, 300);
    await expect(screenOf(page, c)).toHaveAttribute("data-tier", "parked");
    expect([await marked(page, a), await marked(page, b), await marked(page, c)]).toEqual([a, b, c]);
    await clickShape(page, a);
    await expect(screenOf(page, a)).toHaveAttribute("data-painted", "true", { timeout: 2000 });
    expect(await marked(page, a)).toBe(a);
  });
});
