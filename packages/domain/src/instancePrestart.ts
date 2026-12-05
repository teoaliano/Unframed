import type { InstanceState } from "@unframed/contracts";

export const PRESTART_HOVER_MS = 200;
export const PRESTART_FILL_SHARE = 0.5;

export interface PrestartCandidate {
  readonly state: InstanceState;
  readonly demanded: boolean;
  readonly suppressed: boolean;
  readonly installed: boolean;
  readonly setup: { readonly runCommand: string; readonly setupCommand: string; readonly single: boolean } | null;
  readonly othersBusy: boolean;
  readonly runningRss: ReadonlyArray<number>;
  readonly budget: number;
}

export const mayPrestart = (candidate: PrestartCandidate): boolean => {
  const { setup } = candidate;
  if (candidate.state !== "stopped" || candidate.demanded || candidate.suppressed || setup === null) return false;
  if (setup.runCommand.trim() === "") return false;
  if (!candidate.installed && setup.setupCommand.trim() !== "") return false;
  if (setup.single && candidate.othersBusy) return false;
  const total = candidate.runningRss.reduce((sum, rss) => sum + rss, 0);
  const estimate = candidate.runningRss.reduce((largest, rss) => Math.max(largest, rss), 0);
  return total + estimate <= candidate.budget;
};

export interface PrestartQueue {
  readonly running: string | undefined;
  readonly waiting: string | undefined;
}

export const NO_PRESTART: PrestartQueue = { running: undefined, waiting: undefined };

export const prestartWanted = (queue: PrestartQueue, key: string): { readonly queue: PrestartQueue; readonly start: string | undefined } =>
  queue.running === undefined
    ? { queue: { running: key, waiting: undefined }, start: key }
    : { queue: { running: queue.running, waiting: key === queue.running ? undefined : key }, start: undefined };

export const prestartFinished = (queue: PrestartQueue): { readonly queue: PrestartQueue; readonly start: string | undefined } =>
  queue.waiting === undefined ? { queue: NO_PRESTART, start: undefined } : { queue: { running: queue.waiting, waiting: undefined }, start: queue.waiting };

export interface Rect {
  readonly minX: number;
  readonly minY: number;
  readonly maxX: number;
  readonly maxY: number;
}

export const fillingScreen = <T extends { readonly bounds: Rect }>(viewport: Rect, screens: ReadonlyArray<T>): T | undefined => {
  const area = (viewport.maxX - viewport.minX) * (viewport.maxY - viewport.minY);
  if (area <= 0) return undefined;
  let best: { readonly screen: T; readonly share: number } | undefined;
  for (const screen of screens) {
    const w = Math.min(viewport.maxX, screen.bounds.maxX) - Math.max(viewport.minX, screen.bounds.minX);
    const h = Math.min(viewport.maxY, screen.bounds.maxY) - Math.max(viewport.minY, screen.bounds.minY);
    const share = w <= 0 || h <= 0 ? 0 : (w * h) / area;
    if (share >= PRESTART_FILL_SHARE && (best === undefined || share > best.share)) best = { screen, share };
  }
  return best?.screen;
};
