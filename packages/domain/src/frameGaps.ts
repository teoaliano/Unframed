const MISSED_ONE_RATIO = 1.5;
const MISSED_TWO_RATIO = 2.5;

export interface MissedFrames {
  readonly missedOne: number;
  readonly missedTwo: number;
}

export const missedFrames = (gaps: ReadonlyArray<number>, frameTime: number): MissedFrames => ({
  missedOne: gaps.filter((gap) => gap > frameTime * MISSED_ONE_RATIO).length,
  missedTwo: gaps.filter((gap) => gap > frameTime * MISSED_TWO_RATIO).length,
});

export const missedFramesText = (missed: MissedFrames): string => `missed 1+ frame ${missed.missedOne} · missed 2+ ${missed.missedTwo}`;
