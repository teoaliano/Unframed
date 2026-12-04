import { describe, expect, it } from "vitest";
import { summarizeGesture } from "../src/index.ts";

const steady = (count: number, gap: number, from = 0) => Array.from({ length: count }, (_, index) => from + index * gap);

describe("summarizeGesture", () => {
  it("reads a smooth 120 Hz pan as no dropped frames at the display's refresh", () => {
    const summary = summarizeGesture({ frames: steady(121, 8.33), moved: 120, latencies: [20, 22, 24], longFrames: [], zoomFrom: 0.5, zoomTo: 0.5 });
    expect(summary).toMatchObject({ gesture: "pan", ms: 1000, frames: 120, cameraFrames: 120, fps: 120, refreshMs: 8.3, dropped: 0, droppedPct: 0, inputP50: 22, longFrames: 0, blockingMs: 0 });
    expect(summary.scripts).toBeUndefined();
  });

  it("counts each missed refresh inside a long frame, and names the scripts that took longest", () => {
    const frames = [...steady(60, 16.7), 59 * 16.7 + 100, ...steady(30, 16.7, 59 * 16.7 + 116.7)];
    const summary = summarizeGesture({
      frames,
      moved: 80,
      latencies: [],
      longFrames: [
        { duration: 100, blocking: 50, scripts: [{ source: "place@framePool.js", duration: 60 }, { source: "render@react.js", duration: 20 }] },
        { duration: 70, blocking: 20, scripts: [{ source: "place@framePool.js", duration: 30 }, { source: "a@b.js", duration: 5 }, { source: "c@d.js", duration: 1 }] },
      ],
      zoomFrom: 1,
      zoomTo: 2,
    });
    expect(summary).toMatchObject({ gesture: "zoom", refreshMs: 16.7, frameMax: 100, dropped: 5, longFrames: 2, blockingMs: 70, zoomFrom: 1, zoomTo: 2 });
    expect(summary.inputP50).toBeUndefined();
    expect(summary.scripts).toEqual(["90ms place@framePool.js", "20ms render@react.js", "5ms a@b.js"]);
  });

  it("calls a gesture a pan when the zoom moved less than a rounding error", () => {
    expect(summarizeGesture({ frames: steady(10, 16.7), moved: 9, latencies: [], longFrames: [], zoomFrom: 0.75, zoomTo: 0.7500001 }).gesture).toBe("pan");
  });
});
