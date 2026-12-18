import { describe, expect, it } from "vitest";
import { missedFrames, missedFramesText } from "../src/index.ts";

describe("missed frames", () => {
  const frame = 16;

  it("counts a gap as one missed frame once it is nearer two frame times than one, and two once it is nearer three", () => {
    expect(missedFrames([1.2 * frame], frame)).toEqual({ missedOne: 0, missedTwo: 0 });
    expect(missedFrames([1.8 * frame], frame)).toEqual({ missedOne: 1, missedTwo: 0 });
    expect(missedFrames([2.2 * frame], frame)).toEqual({ missedOne: 1, missedTwo: 0 });
    expect(missedFrames([2.8 * frame], frame)).toEqual({ missedOne: 1, missedTwo: 1 });
    expect(missedFrames([frame, 1.2 * frame, 1.8 * frame, 2.8 * frame, 4 * frame], frame)).toEqual({ missedOne: 3, missedTwo: 2 });
  });

  it("labels each count with what it counts", () => {
    expect(missedFramesText(missedFrames([1.2 * frame, 1.8 * frame], frame))).toBe("missed 1+ frame 1 · missed 2+ 0");
  });
});
