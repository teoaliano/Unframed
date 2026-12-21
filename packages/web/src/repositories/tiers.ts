import { emptyTiers, frameChanges, pictureKeyOf, pictureLevel, PREDICT_AHEAD_MS, PREDICT_WINDOW_MS, predictZoom, reduceTiers, tierOf, type PictureLevel, type PredictedScreen, type ScreenTier, type TierEntry, type TierEvent, type TierState, type ViewScreen, type ZoomSample } from "@unframed/domain";
import type { ScreenShapeProps } from "@unframed/contracts";
import { atom, react, unsafe__withoutCapture, type Editor, type TLShapeId } from "tldraw";
import { setTierCounts } from "../fps/screens.ts";
import { perProject } from "../project/perProject.ts";
import { repositoryState } from "./store.ts";
import { activityOn, recordActivity } from "../activity.ts";

const NEAR_MARGIN = 0.5;

const stores = perProject<TierState>("screen tiers", emptyTiers);

export const tiersOf = stores.of;

export const dispatchTier = (project: string, event: TierEvent): void => {
  const store = tiersOf(project);
  const before = store.__unsafe__getWithoutCapture();
  const next = reduceTiers(before, event);
  if (next === before) return;
  if (activityOn()) for (const change of frameChanges(before, next)) recordActivity("screen.tier", { project, shape: change.id, from: change.from, to: change.to, event: event.type });
  store.set(next);
};

export const tierEntry = (project: string, id: string): TierEntry | undefined => tiersOf(project).get().entries.get(id);

export const forgetTiers = (project: string): void => {
  stores.get(project)?.set(emptyTiers());
};

export const holdScreen = (project: string, id: string): (() => void) => {
  dispatchTier(project, { type: "hold", id });
  return () => {
    if (tiersOf(project).get().held === id) dispatchTier(project, { type: "hold", id: undefined });
  };
};

export const watchTierVisibility = (project: string): (() => void) => {
  const onVisibility = () => dispatchTier(project, { type: "hidden", hidden: document.visibilityState === "hidden" });
  document.addEventListener("visibilitychange", onVisibility);
  return () => document.removeEventListener("visibilitychange", onVisibility);
};

const pixelRatio = atom("device pixel ratio", typeof window === "undefined" ? 1 : window.devicePixelRatio || 1);

const watchPixelRatio = (): (() => void) => {
  let query: MediaQueryList | undefined;
  const listen = () => {
    query?.removeEventListener("change", changed);
    query = window.matchMedia(`(resolution: ${window.devicePixelRatio || 1}dppx)`);
    query.addEventListener("change", changed);
  };
  const changed = () => {
    pixelRatio.set(window.devicePixelRatio || 1);
    listen();
  };
  listen();
  return () => query?.removeEventListener("change", changed);
};

export const screenCanvasOf = perProject<Editor | undefined>("screen canvas", () => undefined).of;

export const screenLevel = (editor: Editor, project: string, id: string, w: number): PictureLevel | undefined => {
  const entry = tierEntry(project, id);
  if (entry !== undefined) return entry.level;
  if (screenCanvasOf(project).get() === undefined) return undefined;
  return unsafe__withoutCapture(() => pictureLevel(w * editor.getZoomLevel(), pixelRatio.get()));
};

export const isUpright = (editor: Editor, id: TLShapeId): boolean => editor.getShapePageTransform(id).rotation() === 0;

export const screenView = (editor: Editor): ViewScreen[] => {
  const viewport = editor.getViewportPageBounds();
  const zoom = editor.getZoomLevel();
  const dpr = pixelRatio.get();
  const padX = viewport.w * NEAR_MARGIN;
  const padY = viewport.h * NEAR_MARGIN;
  const screens: ViewScreen[] = [];
  for (const shape of editor.getCurrentPageShapes()) {
    if (shape.type !== "screen") continue;
    const bounds = editor.getShapePageBounds(shape.id);
    if (bounds === undefined) continue;
    const near = bounds.maxX >= viewport.minX - padX && bounds.minX <= viewport.maxX + padX && bounds.maxY >= viewport.minY - padY && bounds.minY <= viewport.maxY + padY;
    const visible = bounds.maxX > viewport.minX && bounds.minX < viewport.maxX && bounds.maxY > viewport.minY && bounds.minY < viewport.maxY;
    const props = shape.props as ScreenShapeProps;
    screens.push({ id: shape.id, width: props.w * zoom, dpr, near, visible, upright: isUpright(editor, shape.id), pictured: pictureKeyOf(props) !== undefined, distance: Math.round(Math.hypot(bounds.midX - viewport.midX, bounds.midY - viewport.midY)) });
  }
  return screens;
};

const predictedScreens = (editor: Editor, zoom: number): PredictedScreen[] => {
  const dpr = pixelRatio.get();
  const screens: PredictedScreen[] = [];
  for (const shape of editor.getCurrentPageShapes()) if (shape.type === "screen") screens.push({ id: shape.id, width: (shape.props as ScreenShapeProps).w * zoom, dpr });
  return screens;
};

const watchZoomPrediction = (editor: Editor, project: string): (() => void) => {
  const samples: ZoomSample[] = [];
  return react("screen zoom prediction", () => {
    const { z } = editor.getCamera();
    if (editor.getCameraState() !== "moving") {
      samples.length = 0;
      return;
    }
    const at = performance.now();
    while (samples.length > 0 && at - samples[0]!.at > PREDICT_WINDOW_MS) samples.shift();
    samples.push({ at, z });
    const zoom = predictZoom(samples, PREDICT_AHEAD_MS);
    if (zoom !== undefined && zoom > z) dispatchTier(project, { type: "predict", screens: unsafe__withoutCapture(() => predictedScreens(editor, zoom)) });
  });
};

const countTiers = (state: TierState) => {
  const counts: Record<Exclude<ScreenTier, "demoting">, number> = { live: 0, warming: 0, parked: 0, snapshot: 0, picture: 0 };
  for (const entry of state.entries.values()) {
    const tier = tierOf(entry);
    counts[tier === "demoting" ? "live" : tier]++;
  }
  setTierCounts(counts);
};

const nearestOf = (editor: Editor, state: TierState, instance: string): string | undefined => {
  let best: { id: string; distance: number } | undefined;
  for (const [id, entry] of state.entries) {
    if (!entry.near) continue;
    const shape = editor.getShape(id as TLShapeId);
    if (shape?.type !== "screen" || (shape.props as ScreenShapeProps).instance !== instance) continue;
    if (best === undefined || entry.distance < best.distance) best = { id, distance: entry.distance };
  }
  return best?.id;
};

export const installScreenTiers = (editor: Editor, project: string, options: { readonly live: boolean; readonly predict: boolean }): (() => void) => {
  const stops: Array<() => void> = [watchPixelRatio()];
  screenCanvasOf(project).set(editor);
  stops.push(react("screen camera", () => dispatchTier(project, { type: "camera", moving: editor.getCameraState() === "moving" })));
  stops.push(
    react("screen view", () => {
      if (editor.getCameraState() === "moving") return;
      dispatchTier(project, { type: "view", screens: screenView(editor) });
    }),
  );
  if (options.predict) stops.push(watchZoomPrediction(editor, project));
  stops.push(react("screen tier counts", () => countTiers(tiersOf(project).get())));
  if (options.live) {
    stops.push(
      react("screen activation", () => {
        const ids = editor.getSelectedShapeIds();
        const only = ids.length === 1 ? editor.getShape(ids[0]!) : undefined;
        if (only?.type === "screen") dispatchTier(project, { type: "activate", id: only.id });
        else dispatchTier(project, { type: "deactivate" });
      }),
    );
    const changes = new Map<string, number>();
    stops.push(
      react("screen edits", () => {
        for (const instance of repositoryState(project).instances.get().values()) {
          const before = changes.get(instance.id);
          changes.set(instance.id, instance.changes);
          if (before === undefined || before === instance.changes) continue;
          const id = nearestOf(editor, tiersOf(project).__unsafe__getWithoutCapture(), instance.id);
          if (id !== undefined) dispatchTier(project, { type: "edited", id, running: instance.state === "live" || instance.state === "starting" });
        }
      }),
    );
  }
  return () => {
    for (const stop of stops) stop();
    if (screenCanvasOf(project).get() === editor) screenCanvasOf(project).set(undefined);
    dispatchTier(project, { type: "camera", moving: false });
  };
};
