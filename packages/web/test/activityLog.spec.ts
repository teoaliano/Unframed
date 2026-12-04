import { readFile } from "node:fs/promises";
import { join } from "node:path";
import type { TestEngine } from "../../engine/test/engineProcess.ts";
import { openCanvas, toast } from "./canvas.ts";
import { expect as agentExpect, test as agentTest } from "./agent.ts";
import { clickShape } from "./generation.ts";
import { expect, test } from "./fixtures.ts";
import { screenShapes, withRepository } from "./screenHarness.ts";

type Event = Record<string, unknown> & { at: string; source: string; kind: string };

const eventsOf = async (engine: TestEngine): Promise<Event[]> =>
  (await readFile(join(engine.dataDir, "logs", "activity.jsonl"), "utf8").catch(() => ""))
    .split("\n")
    .filter((line) => line !== "")
    .map((line) => JSON.parse(line) as Event);

const indexOf = (events: Event[], match: (event: Event) => boolean, after = -1): number => events.findIndex((event, index) => index > after && match(event));

test("selecting a Screen and pressing Reset writes the selection, the Screen's tiers, its frame's load and paint, and the Reset, in order", async ({ page }) => {
  await withRepository(page, {}, async (engine, project) => {
    const [first] = await screenShapes(engine, project);
    const screen = page.locator("[data-testid=screen]");
    await clickShape(page, first.id);
    await expect(screen).toHaveAttribute("data-painted", "true", { timeout: 30_000 });
    await page.getByTestId("selection-toolbar").getByRole("button", { name: "Reset", exact: true }).click();
    await expect.poll(async () => (await eventsOf(engine)).filter((event) => event.kind === "screen.frame.load" && event.shape === first.id).length, { timeout: 15_000 }).toBe(2);

    const events = await eventsOf(engine);
    const web = events.filter((event) => event.source === "web");
    expect(web.every((event) => typeof event.window === "string")).toBe(true);
    expect(web.find((event) => event.kind === "window.open")).toMatchObject({ client: "mac" });
    const selected = indexOf(web, (event) => event.kind === "canvas.selection" && JSON.stringify(event.shapes) === JSON.stringify([{ id: first.id, type: "screen" }]));
    const warming = indexOf(web, (event) => event.kind === "screen.tier" && event.shape === first.id && event.from === "none" && event.to === "warming" && event.event === "activate", selected);
    const load = indexOf(web, (event) => event.kind === "screen.frame.load" && event.shape === first.id, warming);
    const paint = indexOf(web, (event) => event.kind === "screen.frame.paint" && event.shape === first.id, load);
    const live = indexOf(web, (event) => event.kind === "screen.tier" && event.shape === first.id && event.from === "warming" && event.to === "live" && event.event === "ready", warming);
    const reset = indexOf(web, (event) => event.kind === "ui.action" && event.name === "Reset" && event.in === "selection-toolbar", Math.max(paint, live));
    const reload = indexOf(web, (event) => event.kind === "screen.frame.load" && event.shape === first.id, reset);
    expect([selected, warming, load, paint, live, reset, reload].every((index) => index >= 0)).toBe(true);
    expect(web[selected]).toMatchObject({ project, count: 1 });
    expect(web[load]).toMatchObject({ project, route: "/", port: expect.any(Number) });
    expect(events.some((event) => event.source === "engine" && event.kind === "rpc" && event.method === "instances.demand" && event.project === project && event.ok === true)).toBe(true);
    expect(events.some((event) => event.source === "engine" && event.kind === "instance.listening" && event.project === project)).toBe(true);
  });
});

agentTest("an error toast, an uncaught error and an unhandled rejection reach the log with keys redacted, after the tab they happened on", async ({ page, agent }) => {
  await openCanvas(page, agent);
  await page.evaluate(() => window.dispatchEvent(new CustomEvent("unframed:open-link", { detail: "unframed://project/Not A Slug" })));
  await agentExpect(toast(page, "That link is not an Unframed link.")).toBeVisible();
  await page.evaluate(() => {
    setTimeout(() => {
      throw new Error("boom with sk-or-v1-0123456789abcdef0123456789abcdef");
    });
    void Promise.reject(new Error("nobody caught this"));
  });
  await agentExpect.poll(async () => (await eventsOf(agent)).some((event) => event.kind === "window.rejection"), { timeout: 10_000 }).toBe(true);

  const web = (await eventsOf(agent)).filter((event) => event.source === "web");
  const tab = indexOf(web, (event) => event.kind === "tab.switch" && event.to === "default");
  const shown = indexOf(web, (event) => event.kind === "toast.error" && event.title === "That link is not an Unframed link.", tab);
  agentExpect(tab).toBeGreaterThanOrEqual(0);
  agentExpect(shown).toBeGreaterThan(tab);
  agentExpect(web[shown]).toMatchObject({ project: "default" });
  agentExpect(web.find((event) => event.kind === "window.error")).toMatchObject({ error: "Uncaught Error: boom with [redacted]" });
  agentExpect(web.find((event) => event.kind === "window.rejection")).toMatchObject({ error: "nobody caught this" });
  agentExpect(await readFile(join(agent.dataDir, "logs", "activity.jsonl"), "utf8")).not.toContain("sk-or-v1");
});

agentTest("panning and zooming the canvas each write one gesture with its frame rate, input delay and zoom", async ({ page, agent }) => {
  await openCanvas(page, agent);
  const box = (await page.locator(".tl-canvas").boundingBox())!;
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  for (let step = 0; step < 30; step++) {
    await page.mouse.wheel(8, 4);
    await page.waitForTimeout(16);
  }
  await agentExpect.poll(async () => (await eventsOf(agent)).filter((event) => event.kind === "canvas.gesture").length, { timeout: 10_000 }).toBe(1);
  await page.keyboard.down("Control");
  for (let step = 0; step < 30; step++) {
    await page.mouse.wheel(0, -4);
    await page.waitForTimeout(16);
  }
  await page.keyboard.up("Control");
  await agentExpect.poll(async () => (await eventsOf(agent)).filter((event) => event.kind === "canvas.gesture").length, { timeout: 10_000 }).toBe(2);

  const [pan, zoom] = (await eventsOf(agent)).filter((event) => event.kind === "canvas.gesture");
  agentExpect(pan).toMatchObject({ source: "web", project: "default", gesture: "pan", frames: expect.any(Number), fps: expect.any(Number), frameP95: expect.any(Number), inputP50: expect.any(Number), liveFrames: 0 });
  agentExpect(pan!.cameraFrames as number).toBeGreaterThan(5);
  agentExpect(zoom).toMatchObject({ gesture: "zoom", project: "default" });
  agentExpect(zoom!.zoomTo as number).toBeGreaterThan(zoom!.zoomFrom as number);
});
