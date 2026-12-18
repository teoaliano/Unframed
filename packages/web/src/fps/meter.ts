import { missedFrames, missedFramesText } from "@unframed/domain";
import { setClipSink, setRenderSink } from "./renders.ts";
import { screenCounts } from "./screens.ts";

export interface Gesture {
  readonly kind: "drag" | "wheel" | "keys";
  readonly frameTime: number;
  readonly gaps: number[];
  readonly median: number;
  readonly missedOne: number;
  readonly missedTwo: number;
  readonly renders: Record<string, number>;
  readonly clips: Record<string, number>;
}

const IDLE_FRAMES = 30;
const SETTLE_MS = 300;

const median = (values: ReadonlyArray<number>): number => {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1 ? sorted[middle]! : (sorted[middle - 1]! + sorted[middle]!) / 2;
};

const start = () => {
  let frameTime = 0;
  const idle: number[] = [];
  let last = 0;
  let current: { kind: Gesture["kind"]; gaps: number[]; renders: Record<string, number>; clips: Record<string, number>; lastInput: number; dragging: boolean } | undefined;
  const settled: Gesture[] = [];

  const readout = document.createElement("div");
  readout.setAttribute("data-fps-meter", "");
  readout.style.cssText =
    "position:fixed;top:12px;left:50%;transform:translateX(-50%);z-index:2000;padding:4px 8px;border-radius:6px;font:11px ui-monospace,monospace;pointer-events:none;background:var(--fps-meter-surface);color:var(--fps-meter-foreground);border:1px solid var(--fps-meter-border)";
  readout.textContent = "fps: learning";
  document.body.append(readout);

  const screens = document.createElement("div");
  screens.setAttribute("data-fps-screens", "");
  screens.style.cssText = `${readout.style.cssText};top:40px`;
  screens.hidden = true;
  document.body.append(screens);
  setInterval(() => {
    const counts = screenCounts();
    if (counts === undefined) return;
    screens.hidden = false;
    screens.textContent = `screens: live ${counts.live} · warming ${counts.warming} · parked ${counts.parked} · snapshot ${counts.snapshot} · picture ${counts.picture} · replays ${counts.replays} · retries ${counts.retries} · failed ${counts.failed} · lossy ${counts.lossy}`;
  }, 500);

  const finish = () => {
    if (!current) return;
    const gaps = current.gaps;
    const gesture: Gesture = {
      kind: current.kind,
      frameTime,
      gaps,
      median: median(gaps),
      ...missedFrames(gaps, frameTime),
      renders: current.renders,
      clips: current.clips,
    };
    settled.push(gesture);
    current = undefined;
    readout.textContent = `${gesture.kind}: median ${gesture.median.toFixed(1)} ms · ${missedFramesText(gesture)} · ${gaps.length} frames`;
  };

  const input = (kind: Gesture["kind"], dragging?: boolean) => {
    if (frameTime === 0) return;
    if (current && current.kind !== kind && !current.dragging) finish();
    current ??= { kind, gaps: [], renders: {}, clips: {}, lastInput: 0, dragging: false };
    current.lastInput = performance.now();
    if (dragging !== undefined) current.dragging = dragging;
  };

  const tick = (now: number) => {
    if (last !== 0) {
      const gap = now - last;
      if (frameTime === 0) {
        idle.push(gap);
        if (idle.length >= IDLE_FRAMES) {
          frameTime = median(idle);
          readout.textContent = `fps: frame ${frameTime.toFixed(1)} ms`;
        }
      } else if (current) {
        current.gaps.push(gap);
        if (!current.dragging && now - current.lastInput > SETTLE_MS) finish();
      }
    }
    last = now;
    requestAnimationFrame(tick);
  };
  requestAnimationFrame(tick);

  const totals: Record<string, number> = {};
  setRenderSink((shapeId) => {
    totals[shapeId] = (totals[shapeId] ?? 0) + 1;
    if (current) current.renders[shapeId] = (current.renders[shapeId] ?? 0) + 1;
  });
  setClipSink((shapeId) => {
    if (current) current.clips[shapeId] = (current.clips[shapeId] ?? 0) + 1;
  });

  const options = { capture: true, passive: true } as const;
  window.addEventListener("pointerdown", () => input("drag", true), options);
  window.addEventListener("pointermove", (event) => current?.dragging && event.buttons !== 0 && input("drag"), options);
  window.addEventListener("pointerup", () => current?.dragging && input("drag", false), options);
  window.addEventListener("wheel", () => input("wheel"), options);
  window.addEventListener("keydown", () => input("keys"), options);

  (window as Window & { __fps?: unknown }).__fps = {
    dump: (): Gesture[] => settled.slice(),
    renders: (): Record<string, number> => ({ ...totals }),
    frameTime: () => frameTime,
    screens: () => screenCounts(),
  };
};

start();
