export interface GestureLongFrame {
  readonly duration: number;
  readonly blocking: number;
  readonly scripts: ReadonlyArray<{ readonly source: string; readonly duration: number }>;
}

export interface GestureInput {
  readonly frames: ReadonlyArray<number>;
  readonly moved: number;
  readonly latencies: ReadonlyArray<number>;
  readonly longFrames: ReadonlyArray<GestureLongFrame>;
  readonly zoomFrom: number;
  readonly zoomTo: number;
}

export interface GestureSummary {
  readonly gesture: "pan" | "zoom";
  readonly ms: number;
  readonly frames: number;
  readonly cameraFrames: number;
  readonly fps: number;
  readonly refreshMs: number;
  readonly frameP50: number;
  readonly frameP95: number;
  readonly frameMax: number;
  readonly dropped: number;
  readonly droppedPct: number;
  readonly inputP50?: number;
  readonly inputP95?: number;
  readonly longFrames: number;
  readonly blockingMs: number;
  readonly scripts?: ReadonlyArray<string>;
  readonly zoomFrom: number;
  readonly zoomTo: number;
}

const SCRIPTS_KEPT = 3;
const ZOOM_EPSILON = 0.001;

const quantile = (values: ReadonlyArray<number>, q: number): number => {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * q))]!;
};

const tenth = (value: number): number => Math.round(value * 10) / 10;

export const summarizeGesture = (input: GestureInput): GestureSummary => {
  const { frames } = input;
  const intervals = frames.slice(1).map((at, index) => at - frames[index]!);
  const ms = frames.length > 1 ? frames[frames.length - 1]! - frames[0]! : 0;
  const refresh = quantile(intervals, 0.1);
  const dropped = refresh > 0 ? intervals.reduce((sum, gap) => sum + Math.max(0, Math.round(gap / refresh) - 1), 0) : 0;
  const bySource = new Map<string, number>();
  for (const long of input.longFrames) for (const script of long.scripts) bySource.set(script.source, (bySource.get(script.source) ?? 0) + script.duration);
  const scripts = [...bySource]
    .sort((a, b) => b[1] - a[1])
    .slice(0, SCRIPTS_KEPT)
    .map(([source, duration]) => `${Math.round(duration)}ms ${source}`);
  const zoomed = Math.abs(input.zoomTo - input.zoomFrom) > ZOOM_EPSILON * Math.max(input.zoomFrom, ZOOM_EPSILON);
  return {
    gesture: zoomed ? "zoom" : "pan",
    ms: Math.round(ms),
    frames: intervals.length,
    cameraFrames: input.moved,
    fps: ms > 0 ? tenth((intervals.length * 1000) / ms) : 0,
    refreshMs: tenth(refresh),
    frameP50: tenth(quantile(intervals, 0.5)),
    frameP95: tenth(quantile(intervals, 0.95)),
    frameMax: tenth(intervals.length === 0 ? 0 : Math.max(...intervals)),
    dropped,
    droppedPct: tenth((100 * dropped) / Math.max(1, intervals.length + dropped)),
    ...(input.latencies.length === 0 ? {} : { inputP50: tenth(quantile(input.latencies, 0.5)), inputP95: tenth(quantile(input.latencies, 0.95)) }),
    longFrames: input.longFrames.length,
    blockingMs: Math.round(input.longFrames.reduce((sum, long) => sum + long.blocking, 0)),
    ...(scripts.length === 0 ? {} : { scripts }),
    zoomFrom: Math.round(input.zoomFrom * 1000) / 1000,
    zoomTo: Math.round(input.zoomTo * 1000) / 1000,
  };
};
