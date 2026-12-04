import { describe, expect, it } from "vitest";
import { NO_PRESTART, PRESTART_FILL_SHARE, fillingScreen, mayPrestart, prestartFinished, prestartWanted, type PrestartCandidate } from "../src/index.ts";

const GB = 1024 ** 3;

const candidate = (patch: Partial<PrestartCandidate> = {}): PrestartCandidate => ({
  state: "stopped",
  demanded: false,
  suppressed: false,
  installed: true,
  setup: { runCommand: "npm run dev", setupCommand: "npm install", single: false },
  othersBusy: false,
  runningRss: [],
  budget: 4 * GB,
  ...patch,
});

describe("whether a speculative start may run", () => {
  it("starts a stopped, installed Instance whose Setup is saved", () => {
    expect(mayPrestart(candidate())).toBe(true);
    expect(mayPrestart(candidate({ installed: false, setup: { runCommand: "npm run dev", setupCommand: "", single: false } }))).toBe(true);
  });

  it("leaves alone an Instance that is already running, starting, failing or wanted", () => {
    for (const state of ["creating", "installing", "starting", "live", "failed", "removed"] as const) expect(mayPrestart(candidate({ state }))).toBe(false);
    expect(mayPrestart(candidate({ demanded: true }))).toBe(false);
    expect(mayPrestart(candidate({ suppressed: true }))).toBe(false);
  });

  it("never starts an Instance whose Setup is missing or whose install has not finished", () => {
    expect(mayPrestart(candidate({ setup: null }))).toBe(false);
    expect(mayPrestart(candidate({ setup: { runCommand: "  ", setupCommand: "", single: false } }))).toBe(false);
    expect(mayPrestart(candidate({ installed: false }))).toBe(false);
  });

  it("on a single port, waits while another Instance of the Repository runs, starts or is wanted", () => {
    const single = { runCommand: "npm run dev", setupCommand: "", single: true };
    expect(mayPrestart(candidate({ setup: single, othersBusy: true }))).toBe(false);
    expect(mayPrestart(candidate({ setup: single }))).toBe(true);
    expect(mayPrestart(candidate({ othersBusy: true }))).toBe(true);
  });

  it("starts only when the running servers and one more of the largest still fit the memory budget, so nothing is ever stopped to make room", () => {
    expect(mayPrestart(candidate({ runningRss: [1 * GB, 1 * GB], budget: 3 * GB }))).toBe(true);
    expect(mayPrestart(candidate({ runningRss: [1 * GB, 1 * GB], budget: 2.5 * GB }))).toBe(false);
    expect(mayPrestart(candidate({ runningRss: [], budget: 1 }))).toBe(true);
  });
});

describe("one speculative start at a time", () => {
  it("starts the first intent and holds the next", () => {
    const first = prestartWanted(NO_PRESTART, "a");
    expect(first.start).toBe("a");
    const second = prestartWanted(first.queue, "b");
    expect(second.start).toBeUndefined();
    expect(second.queue).toEqual({ running: "a", waiting: "b" });
  });

  it("lets a newer intent replace one still waiting, and drops a waiting one when the running Instance is wanted again", () => {
    const held = prestartWanted(prestartWanted(NO_PRESTART, "a").queue, "b").queue;
    expect(prestartWanted(held, "c").queue).toEqual({ running: "a", waiting: "c" });
    expect(prestartWanted(held, "a").queue).toEqual({ running: "a", waiting: undefined });
  });

  it("starts the waiting intent when the running one finishes, and goes quiet after that", () => {
    const held = prestartWanted(prestartWanted(NO_PRESTART, "a").queue, "b").queue;
    const next = prestartFinished(held);
    expect(next.start).toBe("b");
    expect(next.queue).toEqual({ running: "b", waiting: undefined });
    expect(prestartFinished(next.queue)).toEqual({ queue: NO_PRESTART, start: undefined });
  });
});

describe("a Screen filling the view", () => {
  const viewport = { minX: 0, minY: 0, maxX: 1000, maxY: 1000 };
  const screen = (name: string, minX: number, minY: number, maxX: number, maxY: number) => ({ name, bounds: { minX, minY, maxX, maxY } });

  it(`counts a Screen covering at least ${PRESTART_FILL_SHARE * 100}% of the view`, () => {
    expect(fillingScreen(viewport, [screen("big", -500, -500, 1500, 500)])?.name).toBe("big");
    expect(fillingScreen(viewport, [screen("small", 0, 0, 600, 600)])).toBeUndefined();
    expect(fillingScreen(viewport, [screen("away", 2000, 2000, 4000, 4000)])).toBeUndefined();
  });

  it("picks the Screen that covers the most", () => {
    expect(fillingScreen(viewport, [screen("half", 0, 0, 1000, 500), screen("most", 0, 0, 1000, 800)])?.name).toBe("most");
  });
});
