import { react, type Editor } from "tldraw";
import { summarizeGesture, type GestureLongFrame } from "@unframed/domain";
import { activityOn, recordActivity } from "../activity.ts";

const END_AFTER_IDLE_MS = 250;
const MIN_FRAMES = 6;

interface LongAnimationFrameEntry extends PerformanceEntry {
  readonly blockingDuration: number;
  readonly scripts: ReadonlyArray<{ readonly duration: number; readonly sourceURL: string; readonly sourceFunctionName: string; readonly invoker: string }>;
}

interface Gesture {
  readonly frames: number[];
  readonly latencies: number[];
  readonly longFrames: GestureLongFrame[];
  readonly zoomFrom: number;
  pending: number[];
  moved: number;
  camera: string;
  raf: number;
  observer: PerformanceObserver | undefined;
}

const fileOf = (url: string): string => url.split("/").pop()?.split("?")[0] ?? "";

const sourceOf = (script: LongAnimationFrameEntry["scripts"][number]): string => {
  const file = fileOf(script.sourceURL);
  const name = script.sourceFunctionName === "" ? script.invoker : script.sourceFunctionName;
  return file === "" ? name : `${name}@${file}`;
};

const observeLongFrames = (into: GestureLongFrame[]): PerformanceObserver | undefined => {
  if (!PerformanceObserver.supportedEntryTypes.includes("long-animation-frame")) return undefined;
  const observer = new PerformanceObserver((list) => {
    for (const entry of list.getEntries() as LongAnimationFrameEntry[]) {
      into.push({ duration: entry.duration, blocking: entry.blockingDuration, scripts: entry.scripts.map((script) => ({ source: sourceOf(script), duration: script.duration })) });
    }
  });
  observer.observe({ type: "long-animation-frame", buffered: false });
  return observer;
};

const cameraKey = (editor: Editor): string => {
  const { x, y, z } = editor.getCamera();
  return `${x} ${y} ${z}`;
};

export const installGestureReport = (editor: Editor, project: string): (() => void) => {
  let gesture: Gesture | undefined;
  let ending: ReturnType<typeof setTimeout> | undefined;
  const container = editor.getContainer();

  const onWheel = (event: WheelEvent) => {
    gesture?.pending.push(event.timeStamp);
  };
  const onPointer = (event: PointerEvent) => {
    if (gesture !== undefined && event.buttons !== 0) gesture.pending.push(event.timeStamp);
  };

  const tick = (now: number) => {
    if (gesture === undefined) return;
    gesture.frames.push(now);
    const key = cameraKey(editor);
    if (key !== gesture.camera) {
      gesture.camera = key;
      gesture.moved += 1;
      for (const at of gesture.pending) if (now >= at) gesture.latencies.push(now - at);
      gesture.pending = [];
    }
    gesture.raf = requestAnimationFrame(tick);
  };

  const begin = () => {
    const longFrames: GestureLongFrame[] = [];
    gesture = { frames: [], latencies: [], longFrames, zoomFrom: editor.getZoomLevel(), pending: [], moved: 0, camera: cameraKey(editor), raf: 0, observer: observeLongFrames(longFrames) };
    gesture.raf = requestAnimationFrame(tick);
    container.addEventListener("wheel", onWheel, { capture: true, passive: true });
    container.addEventListener("pointermove", onPointer, { capture: true, passive: true });
  };

  const end = () => {
    ending = undefined;
    const done = gesture;
    gesture = undefined;
    if (done === undefined) return;
    cancelAnimationFrame(done.raf);
    done.observer?.disconnect();
    container.removeEventListener("wheel", onWheel, { capture: true });
    container.removeEventListener("pointermove", onPointer, { capture: true });
    if (done.frames.length < MIN_FRAMES) return;
    const summary = summarizeGesture({ frames: done.frames, moved: done.moved, latencies: done.latencies, longFrames: done.longFrames, zoomFrom: done.zoomFrom, zoomTo: editor.getZoomLevel() });
    const hosts = [...document.querySelectorAll("[data-screen-of]")];
    const parked = hosts.filter((host) => host.getAttribute("data-parked") === "true").length;
    const rendering = editor.getRenderingShapes().length;
    recordActivity("canvas.gesture", {
      project,
      ...summary,
      shapes: rendering - editor.getCulledShapes().size,
      liveFrames: hosts.length - parked,
      parkedFrames: parked,
      selected: editor.getSelectedShapeIds().length,
    });
  };

  const stop = react("activity canvas gesture", () => {
    const moving = editor.getCameraState() === "moving";
    if (moving) {
      clearTimeout(ending);
      ending = undefined;
      if (gesture === undefined && activityOn()) begin();
      return;
    }
    if (gesture !== undefined && ending === undefined) ending = setTimeout(end, END_AFTER_IDLE_MS);
  });

  return () => {
    stop();
    clearTimeout(ending);
    end();
  };
};
