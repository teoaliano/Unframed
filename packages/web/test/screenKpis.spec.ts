import { appendFileSync } from "node:fs";
import type { CDPSession, Page } from "@playwright/test";
import { expect, test } from "./fixtures.ts";
import { putShapes, screenShapes, withRepository } from "./screenHarness.ts";

test.describe.configure({ timeout: 900_000 });
test.skip(
  process.env.CI !== undefined,
  "a seven-minute benchmark: run it with pnpm test:perf on real hardware",
);

const OUT = process.env.UNFRAMED_KPI_OUT;
const LABEL = process.env.UNFRAMED_KPI_LABEL ?? "run";
const RUNS = Number(process.env.UNFRAMED_KPI_RUNS ?? 5);
const PAN_ONLY = process.env.UNFRAMED_KPI_ONLY === "pan";
const COLUMNS = 6;
const ROWS = 5;
const OPEN_MENU = {
  state: "the menu open",
  steps: [{ action: "click", target: { role: "button", name: "Menu" } }],
};

const report = (kpi: string, value: unknown) => {
  const line = JSON.stringify({ label: LABEL, kpi, value });
  console.log(line);
  if (OUT !== undefined) appendFileSync(OUT, `${line}\n`);
};

const PROBE = `(() => {
  if (window.top !== window) return;
  const native = window.requestAnimationFrame.bind(window);
  let queue = new Map();
  let next = 1;
  let armed = false;
  const kpi = { target: null, recording: false, frames: [], sync: [], flushes: 0, marks: {} };
  const measure = () => {
    if (kpi.target === null) return;
    const slot = document.querySelector('[data-shape-id="' + kpi.target + '"] [data-screen-slot]');
    const host = document.querySelector('[data-screen-of="' + kpi.target + '"]');
    const frame = host && host.querySelector("iframe[data-screen-frame]");
    if (!slot || !host || !frame) return;
    const a = slot.getBoundingClientRect();
    const b = frame.getBoundingClientRect();
    kpi.sync.push({ ax: a.left, ay: a.top, dx: b.left - a.left, dy: b.top - a.top, dw: b.width - a.width, dh: b.height - a.height, shown: host.style.visibility !== "hidden" });
  };
  const flush = (time) => {
    armed = false;
    const run = queue;
    queue = new Map();
    for (const callback of run.values()) {
      try { callback(time); } catch (error) { setTimeout(() => { throw error; }); }
    }
    kpi.flushes++;
    if (kpi.recording) { kpi.frames.push(time); measure(); }
  };
  window.requestAnimationFrame = (callback) => {
    const id = next++;
    queue.set(id, callback);
    if (!armed) { armed = true; native(flush); }
    return id;
  };
  window.cancelAnimationFrame = (id) => { queue.delete(id); };
  const mark = (name) => { if (kpi.marks[name] === undefined) kpi.marks[name] = performance.now(); };
  window.addEventListener("pointerdown", () => mark("pointerdown"), { capture: true });
  window.addEventListener("message", (event) => {
    const type = event.data && event.data.type;
    if (type === "unframed:screen:ready") mark("ready");
    if (type === "unframed:screen:paint") mark("paint");
    if (type === "unframed:screen:steps") mark("steps");
  });
  const watch = () => {
    new MutationObserver(() => {
      if (kpi.target === null) return;
      const host = document.querySelector('[data-screen-of="' + kpi.target + '"]');
      const frame = host && host.querySelector("iframe[data-screen-frame]");
      if (frame) mark("iframe");
      if (host && host.getAttribute("data-painted") === "true") mark("painted");
      if (frame && frame.getAttribute("data-interactive") === "true") mark("interactive");
    }).observe(document.documentElement, { subtree: true, childList: true, attributes: true, attributeFilter: ["data-painted", "data-interactive", "src"] });
  };
  window.__kpi = kpi;
  if (document.documentElement) watch(); else document.addEventListener("DOMContentLoaded", watch, { once: true });
})();`;

const METRICS = [
  "LayoutCount",
  "RecalcStyleCount",
  "LayoutDuration",
  "RecalcStyleDuration",
  "ScriptDuration",
  "TaskDuration",
] as const;

const metrics = async (cdp: CDPSession): Promise<Record<string, number>> => {
  const { metrics: all } = await cdp.send("Performance.getMetrics");
  return Object.fromEntries(
    all
      .filter((metric) =>
        (METRICS as ReadonlyArray<string>).includes(metric.name),
      )
      .map((metric) => [metric.name, metric.value]),
  );
};

const delta = (before: Record<string, number>, after: Record<string, number>) =>
  Object.fromEntries(
    METRICS.map((name) => [name, (after[name] ?? 0) - (before[name] ?? 0)]),
  );

const quantile = (values: ReadonlyArray<number>, q: number) => {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * q))]!;
};

const median = (values: ReadonlyArray<number>) => quantile(values, 0.5);

const round = (value: number, places = 2) => Number(value.toFixed(places));

const host = (page: Page, project: string) =>
  page.locator(`[data-canvas-project="${project}"]`);

const screenOf = (page: Page, project: string, id: string) =>
  host(page, project).locator(`[data-shape-id="${id}"] [data-testid=screen]`);

const pan = async (page: Page, ms: number, zoom = false) => {
  await page.mouse.move(80, 600);
  if (zoom) await page.keyboard.down("Control");
  const started = Date.now();
  for (let step = 0; Date.now() - started < ms; step++) {
    const direction = Math.floor(step / 40) % 2 === 0 ? 1 : -1;
    if (zoom) await page.mouse.wheel(0, 6 * direction);
    else await page.mouse.wheel(14 * direction, 9 * direction);
    await page.waitForTimeout(16);
  }
  if (zoom) await page.keyboard.up("Control");
};

const recordGesture = async (
  page: Page,
  cdp: CDPSession,
  target: string,
  gesture: () => Promise<void>,
) => {
  await page.evaluate((id) => {
    const kpi = (window as any).__kpi;
    kpi.target = id;
    kpi.frames = [];
    kpi.sync = [];
    kpi.recording = true;
  }, target);
  const before = await metrics(cdp);
  await gesture();
  await page.waitForTimeout(400);
  const after = await metrics(cdp);
  const kpi = await page.evaluate(() => {
    const kpi = (window as any).__kpi;
    kpi.recording = false;
    return {
      frames: kpi.frames as number[],
      sync: kpi.sync as Array<{
        ax: number;
        ay: number;
        dx: number;
        dy: number;
        dw: number;
        dh: number;
        shown: boolean;
      }>,
    };
  });
  const gaps = kpi.frames
    .slice(1)
    .map((time, index) => time - kpi.frames[index]!);
  const shown = kpi.sync.filter((sample) => sample.shown);
  const offsets = shown.map((sample) =>
    Math.max(Math.abs(sample.dx), Math.abs(sample.dy)),
  );
  const work = delta(before, after);
  const frames = Math.max(1, kpi.frames.length);
  return {
    frames: kpi.frames.length,
    frameMedianMs: round(median(gaps)),
    frameP95Ms: round(quantile(gaps, 0.95)),
    over33Pct: round(
      (gaps.filter((gap) => gap > 33.4).length / Math.max(1, gaps.length)) *
        100,
    ),
    travelPx: round(
      Math.max(
        0,
        ...kpi.sync.map((sample) =>
          Math.hypot(sample.ax - kpi.sync[0]!.ax, sample.ay - kpi.sync[0]!.ay),
        ),
      ),
    ),
    syncSamples: shown.length,
    syncOffsetMaxPx: round(Math.max(0, ...offsets)),
    syncOffsetP95Px: round(quantile(offsets, 0.95)),
    syncFramesOff1PxPct: round(
      (offsets.filter((offset) => offset > 1).length /
        Math.max(1, offsets.length)) *
        100,
    ),
    layoutsPerFrame: round(work.LayoutCount! / frames),
    styleRecalcsPerFrame: round(work.RecalcStyleCount! / frames),
    layoutMsPerFrame: round((work.LayoutDuration! * 1000) / frames, 3),
    scriptMsPerFrame: round((work.ScriptDuration! * 1000) / frames, 3),
    taskMsPerFrame: round((work.TaskDuration! * 1000) / frames, 3),
  };
};

const stuck: unknown[] = [];
let opens = 0;

const openTimeline = async (page: Page, project: string, id: string) => {
  await page.evaluate((id) => {
    const kpi = (window as any).__kpi;
    kpi.target = id;
    kpi.marks = {};
  }, id);
  opens++;
  const box = (await screenOf(page, project, id).boundingBox())!;
  if (
    box.x < 0 ||
    box.y < 0 ||
    box.x + box.width > 1280 ||
    box.y + box.height > 720
  )
    throw new Error(
      `Screen ${id} is not wholly in view: ${JSON.stringify(box)}`,
    );
  await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
  const frame = page.locator(
    `[data-screen-of="${id}"] iframe[data-screen-frame][data-interactive=true]`,
  );
  const opened = await expect(frame)
    .toHaveCount(1, { timeout: 20_000 })
    .then(
      () => true,
      () => false,
    );
  if (!opened) {
    stuck.push(
      await page.evaluate((id) => {
        const host = document.querySelector(`[data-screen-of="${id}"]`);
        const card = document.querySelector(
          `[data-shape-id="${id}"] [data-testid=screen]`,
        );
        const frame = host?.querySelector("iframe[data-screen-frame]");
        return {
          id,
          card:
            card === null
              ? null
              : Object.fromEntries(
                  [...card.attributes]
                    .filter((a) => a.name.startsWith("data-"))
                    .map((a) => [a.name, a.value]),
                ),
          host:
            host === null
              ? null
              : Object.fromEntries(
                  [...host.attributes]
                    .filter((a) => a.name.startsWith("data-"))
                    .map((a) => [a.name, a.value]),
                ),
          frame:
            frame === null || frame === undefined
              ? null
              : {
                  src: frame.getAttribute("src"),
                  interactive: frame.getAttribute("data-interactive"),
                },
          meter:
            document.querySelector("[data-fps-screens]")?.textContent ?? null,
          marks: (window as any).__kpi.marks,
        };
      }, id),
    );
    if (process.env.UNFRAMED_KPI_SHOT)
      await page.screenshot({
        path: process.env.UNFRAMED_KPI_SHOT.replace(
          /\.png$/,
          `-stuck-${stuck.length}.png`,
        ),
      });
    return { stuck: 1 };
  }
  await expect(screenOf(page, project, id)).toHaveAttribute(
    "data-painted",
    "true",
  );
  const marks = await page.evaluate(
    () => (window as any).__kpi.marks as Record<string, number>,
  );
  const from = marks.pointerdown!;
  return {
    stuck: 0,
    ...Object.fromEntries(
      Object.entries(marks)
        .filter(([name]) => name !== "pointerdown")
        .map(([name, at]) => [name, Math.round(at - from)]),
    ),
  };
};

const deselect = async (page: Page) => {
  await page.keyboard.press("Escape");
  await page.keyboard.press("Escape");
};

const idleFor = async (page: Page, cdp: CDPSession) => {
  const runs = [];
  for (let run = 0; run < RUNS; run++) {
    const flushes = await page.evaluate(
      () => (window as any).__kpi.flushes as number,
    );
    const before = await metrics(cdp);
    await page.waitForTimeout(3000);
    const after = await metrics(cdp);
    const work = delta(before, after);
    const done = await page.evaluate(
      () => (window as any).__kpi.flushes as number,
    );
    runs.push({
      rafFramesPerSec: round((done - flushes) / 3),
      layoutsPerSec: round(work.LayoutCount! / 3),
      styleRecalcsPerSec: round(work.RecalcStyleCount! / 3),
      scriptMsPerSec: round((work.ScriptDuration! * 1000) / 3),
      taskMsPerSec: round((work.TaskDuration! * 1000) / 3),
    });
  }
  return summarise(runs);
};

const summarise = (runs: ReadonlyArray<Record<string, number>>) => {
  const names = [...new Set(runs.flatMap((run) => Object.keys(run)))];
  return Object.fromEntries(
    names.map((name) => [
      name,
      {
        median: median(
          runs.map((run) => run[name] ?? NaN).filter(Number.isFinite),
        ),
        max: Math.max(...runs.map((run) => run[name] ?? 0)),
      },
    ]),
  );
};

test("Screen KPIs: open latency, pan smoothness and frame sync, idle cost, viewport fidelity, state across switches", async ({
  page,
}) => {
  await page.addInitScript({ content: PROBE });
  await withRepository(
    page,
    { UNFRAMED_TEST_RENDERER: undefined },
    async (engine, project) => {
      const [first] = await screenShapes(engine, project);
      const ids = Array.from({ length: COLUMNS * ROWS }, (_, index) =>
        index === 0 ? (first.id as string) : `shape:kpi-${index}`,
      );
      await putShapes(
        engine,
        project,
        ids.map((id, index) => ({
          ...first,
          id,
          index: `a1${String(index).padStart(3, "0")}V`,
          x: (index % COLUMNS) * 1400,
          y: Math.floor(index / COLUMNS) * 960,
          props: {
            ...first.props,
            w: 1280,
            h: 800,
            route: index % 2 === 0 ? `/app/k${index}` : `/app/s${index}`,
            ...(index % 2 === 1 ? OPEN_MENU : {}),
          },
        })),
      );
      await page.goto(`${engine.origin}/?fps=1`);
      await expect(
        host(page, project).locator("[data-testid=screen]"),
      ).toHaveCount(ids.length, { timeout: 30_000 });
      await page.keyboard.press("Shift+1");
      await expect(
        host(page, project).locator("[data-testid=screen][data-picture]"),
      ).toHaveCount(ids.length, { timeout: 240_000 });
      const cdp = await page.context().newCDPSession(page);
      await cdp.send("Performance.enable");
      await page.mouse.move(5, 300);
      await page.waitForTimeout(1500);
      report("idle, no Screen opened yet (no input)", await idleFor(page, cdp));

      const center = ids[2 * COLUMNS + 2]!;
      for (let step = 0; step < 200; step++) {
        const box = (await screenOf(page, project, center).boundingBox())!;
        if (box.width >= 300) break;
        await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
        await page.keyboard.down("Control");
        await page.mouse.wheel(0, box.width < 250 ? -20 : -4);
        await page.keyboard.up("Control");
        await page.waitForTimeout(50);
      }
      {
        const box = (await screenOf(page, project, center).boundingBox())!;
        await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
        await page.mouse.wheel(
          box.x + box.width / 2 - 640,
          box.y + box.height / 2 - 380,
        );
        await page.waitForTimeout(800);
        await page.mouse.click(
          box.x + box.width / 2 - (box.x + box.width / 2 - 640),
          box.y + box.height / 2 - (box.y + box.height / 2 - 380),
        );
      }
      await deselect(page);
      await page.waitForTimeout(3500);
      if (process.env.UNFRAMED_KPI_SHOT)
        await page.screenshot({ path: process.env.UNFRAMED_KPI_SHOT });

      const warm = await openTimeline(page, project, center);
      report("warmup open (instance already running)", warm);
      await deselect(page);
      await page.waitForTimeout(3500);

      const neighbours = [
        ids[2 * COLUMNS + 1]!,
        ids[2 * COLUMNS + 3]!,
        ids[1 * COLUMNS + 2]!,
        ids[3 * COLUMNS + 2]!,
        ids[1 * COLUMNS + 1]!,
        ids[1 * COLUMNS + 3]!,
        ids[3 * COLUMNS + 1]!,
        ids[3 * COLUMNS + 3]!,
      ];
      if (!PAN_ONLY) {
        const plain: Array<Record<string, number>> = [];
        const stateful: Array<Record<string, number>> = [];
        for (let run = 0; run < RUNS; run++) {
          for (const id of neighbours) {
            const index = ids.indexOf(id);
            const timeline = await openTimeline(page, project, id);
            (index % 2 === 1 ? stateful : plain).push(timeline);
            await deselect(page);
            await page.waitForTimeout(3000);
          }
        }
        report(
          "cold open, plain route (ms from pointerdown)",
          summarise(plain),
        );
        report(
          "cold open, route with steps (ms from pointerdown)",
          summarise(stateful),
        );

        const reopen: Array<Record<string, number>> = [];
        for (let run = 0; run < RUNS; run++) {
          await openTimeline(page, project, neighbours[0]!);
          await deselect(page);
          await page.waitForTimeout(3000);
          reopen.push(await openTimeline(page, project, neighbours[0]!));
          await deselect(page);
          await page.waitForTimeout(3000);
        }
        report(
          "re-open a parked Screen (ms from pointerdown)",
          summarise(reopen),
        );

        const switches: Array<Record<string, number>> = [];
        for (let run = 0; run < RUNS; run++) {
          await openTimeline(page, project, neighbours[2]!);
          switches.push(await openTimeline(page, project, neighbours[3]!));
          await deselect(page);
          await page.waitForTimeout(3000);
        }
        report(
          "switch straight from one live Screen to another, the second never parked (ms)",
          summarise(switches),
        );
      }
      await openTimeline(page, project, center);
      await page.waitForTimeout(1000);
      const pans = [];
      for (let run = 0; run < RUNS; run++)
        pans.push(
          await recordGesture(page, cdp, center, () => pan(page, 3000)),
        );
      report("pan with a selected live Screen, 30 Screens", summarise(pans));
      expect(
        Math.max(...pans.map((pan) => pan.syncOffsetMaxPx)),
      ).toBeLessThanOrEqual(1);
      const zooms = [];
      for (let run = 0; run < RUNS; run++)
        zooms.push(
          await recordGesture(page, cdp, center, () => pan(page, 3000, true)),
        );
      report("zoom with a selected live Screen, 30 Screens", summarise(zooms));
      expect(
        Math.max(...zooms.map((zoom) => zoom.syncOffsetMaxPx)),
      ).toBeLessThanOrEqual(1);

      await page.mouse.move(5, 300);
      await page.waitForTimeout(1500);
      report(
        "idle with a selected live Screen (no input)",
        await idleFor(page, cdp),
      );

      const props = { w: 1280, h: 800 };
      const app = page.frames().find((frame) => frame.url().includes("/app/k"));
      const viewport =
        app === undefined
          ? null
          : await app.evaluate(() => ({
              w: window.innerWidth,
              h: window.innerHeight,
            }));
      report("viewport fidelity: live page size vs Screen size", {
        screen: props,
        page: viewport,
        exact:
          viewport !== null && viewport.w === props.w && viewport.h === props.h,
      });
      expect(viewport).toEqual(props);

      if (!PAN_ONLY) {
        await deselect(page);
        await page.mouse.move(5, 300);
        await page.waitForTimeout(3500);
        report(
          "idle, nothing selected, pages parked (no input)",
          await idleFor(page, cdp),
        );
        await page.keyboard.press("Shift+1");
        await page.waitForTimeout(500);
        for (let step = 0; step < 200; step++) {
          const box = (await screenOf(page, project, center).boundingBox())!;
          if (box.width >= 300) break;
          await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
          await page.keyboard.down("Control");
          await page.mouse.wheel(0, box.width < 250 ? -20 : -4);
          await page.keyboard.up("Control");
          await page.waitForTimeout(50);
        }
        {
          const box = (await screenOf(page, project, center).boundingBox())!;
          await page.mouse.move(640, 360);
          await page.mouse.wheel(
            box.x + box.width / 2 - 640,
            box.y + box.height / 2 - 380,
          );
          await page.waitForTimeout(800);
        }
        const kept: Record<string, boolean> = {};
        for (const away of [1, 2, 3, 4]) {
          const subject = neighbours[4]!;
          await openTimeline(page, project, subject);
          const subjectFrame = page
            .frames()
            .find(
              (frame) =>
                frame.url().includes(`/app/k${ids.indexOf(subject)}`) ||
                frame.url().includes(`/app/s${ids.indexOf(subject)}`),
            );
          await subjectFrame?.evaluate(() => {
            const input =
              document.querySelector<HTMLInputElement>("#search-box")!;
            input.value = "typed";
            input.dispatchEvent(new Event("input"));
          });
          for (const other of neighbours
            .slice(5, 5 + away)
            .concat(away > 3 ? [neighbours[0]!] : []))
            await openTimeline(page, project, other);
          await openTimeline(page, project, subject);
          const back = page
            .frames()
            .find(
              (frame) =>
                frame.url().includes(`/app/k${ids.indexOf(subject)}`) ||
                frame.url().includes(`/app/s${ids.indexOf(subject)}`),
            );
          kept[`after ${away} other Screen${away === 1 ? "" : "s"}`] =
            (await back?.evaluate(
              () =>
                document.querySelector<HTMLElement>("#echo")?.textContent ===
                "typed",
            )) === true;
          await deselect(page);
          await page.waitForTimeout(3000);
        }
        report("typed text kept when coming back to a Screen", kept);
        report("opens that never became usable within 20 s", {
          opens,
          stuck: stuck.length,
          details: stuck,
        });
        expect(stuck).toEqual([]);
      }
    },
  );
});
