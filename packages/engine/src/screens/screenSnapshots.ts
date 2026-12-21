import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import type { Instance, ScreenCapturePart } from "@unframed/contracts";
import { checkSavedState, framePart, type FramePart, lostOf, lostSomething, partExtension, type PictureLost, RecentMap, type ScreenAppearance, pictureContentType, pictureFileName, resolvePictureParts, screenHoldsState, screenSignature, screenUrl, STEP_TIMEOUT_MS, stateRoute } from "@unframed/domain";
import type { TLRecord } from "@tldraw/tlschema";
import type { Page } from "puppeteer-core";
import { type HeadlessChrome, pageShot } from "../artifacts/headlessChrome.ts";
import { stubSnapshotPng } from "../artifacts/snapshots.ts";
import { errorText, logError, logInfo } from "../log.ts";
import { activity } from "../activity.ts";
import type { ScreenStatePayload } from "../instances/stateTokens.ts";
import { isScreenShape, type ScreenShape } from "./firstScreen.ts";
import { pictureKey, type PictureRasters, type PictureStore } from "./pictureStore.ts";
import { scalePngs } from "./pngScale.ts";

const DEBOUNCE_MS = 1000;
const SETTLE_MS = 500;
const LOAD_TIMEOUT_MS = 20_000;
const SNAPSHOT_TIMEOUT_MS = 15_000;
const FRAME_TIMEOUT_MS = 5000;
const FRAME_SETTLE_MS = 300;
const FRAME_CACHE_MS = 10_000;
const LIVE_PICTURES_KEPT = 4;
const RENDER_DRAW_WAIT_MS = 30_000;
const STORAGE_SETTLE_GAP_MS = 30_000;
const FRAME_PLACEHOLDER = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGN4+vQpAAViArCRv9DsAAAAAElFTkSuQmCC", "base64");
const PICTURE_ORIGIN = "http://picture.invalid";
const PICTURE_PAGE = `${PICTURE_ORIGIN}/page.html`;

export interface ScreenJob {
  readonly url: string;
  readonly w: number;
  readonly h: number;
  readonly dials: Readonly<Record<string, unknown>> | undefined;
  readonly steps?: number | undefined;
}

export interface PageCopy {
  readonly html: string;
  readonly w: number;
  readonly h: number;
  readonly parts: ReadonlyArray<ScreenCapturePart>;
  readonly lost?: unknown;
}

export interface StoredCapture {
  readonly key: string | null;
  readonly lost?: PictureLost | undefined;
}

export interface ScreenCapture extends PictureRasters {
  readonly snapshot?: PageCopy | undefined;
}

export type ScreenRenderer = (job: ScreenJob) => Promise<ScreenCapture | undefined>;

export interface RasterJob {
  readonly html: string;
  readonly w: number;
  readonly h: number;
  readonly part: (name: string) => Promise<Buffer | undefined>;
}

export type ScreenRasterizer = (job: RasterJob) => Promise<PictureRasters | undefined>;

export type FrameRenderer = (job: FramePart) => Promise<Buffer | undefined>;

const framePlaceholder = (frame: FramePart): Buffer | undefined => (frame.w > 200 && frame.h > 120 ? FRAME_PLACEHOLDER : undefined);

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

const escapeHtml = (text: string) => text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

const stubRasters = (text: Readonly<Record<string, unknown>>): PictureRasters => ({
  png: stubSnapshotPng({ ...text, variant: "full" }),
  w384: stubSnapshotPng({ ...text, variant: "w384" }),
  w128: stubSnapshotPng({ ...text, variant: "w128" }),
});

export const stubScreenRenderer: ScreenRenderer = async (job) => {
  await sleep(Number(new URL(job.url).searchParams.get("render-ms")) || 150);
  return {
    ...stubRasters({ url: job.url, w: job.w, h: job.h, dials: job.dials ?? null }),
    snapshot: {
      html: `<!doctype html><html><head><style>h1 { color: rgb(1, 2, 3); }</style></head><body><h1>Stub</h1><p>${escapeHtml(job.url)}</p><p>${escapeHtml(JSON.stringify(job.dials ?? null))}</p></body></html>`,
      w: job.w,
      h: job.h,
      parts: [],
    },
  };
};

export const stubScreenRasterizer =
  (hold: string | undefined): ScreenRasterizer =>
  async (job) => {
    while (hold !== undefined && existsSync(hold)) await sleep(20);
    await sleep(50 + Math.min(400, Math.floor(job.html.length / 100)));
    return stubRasters({ html: pictureKey(job.html, job.w, job.h), w: job.w, h: job.h });
  };

export const stubFrameRenderer: FrameRenderer = async (job) => {
  await sleep(20);
  return new URL(job.url).searchParams.get("render") === "fail" ? undefined : stubSnapshotPng({ frame: job.url, w: job.w, h: job.h });
};

const rastersOf = async (page: Page): Promise<PictureRasters> => {
  const png = Buffer.from(await page.screenshot({ type: "png" }));
  const [w384, w128] = await scalePngs(png, [384, 128]);
  return { png, w384: w384!, w128: w128! };
};

const fitSize = (sent: number, own: number): number => (sent > 0 && sent < own ? sent : own);

const stateOf = (shape: ScreenShape) => ({ route: shape.props.route, steps: Array.isArray(shape.props.steps) ? shape.props.steps : [], mocks: Array.isArray(shape.props.mocks) ? shape.props.mocks : [], seed: shape.props.seed });

const isPageCopy = (value: unknown): value is PageCopy => {
  const copy = value as { html?: unknown; w?: unknown; h?: unknown; parts?: unknown } | null;
  return (
    typeof copy === "object" &&
    copy !== null &&
    typeof copy.html === "string" &&
    typeof copy.w === "number" &&
    typeof copy.h === "number" &&
    Array.isArray(copy.parts) &&
    copy.parts.every((part: { url?: unknown; type?: unknown; data?: unknown } | null) => typeof part === "object" && part !== null && typeof part.url === "string" && typeof part.type === "string" && (typeof part.data === "string" || part.data === null))
  );
};

export type AppearanceSource = () => Promise<ScreenAppearance | undefined>;

const NO_APPEARANCE: AppearanceSource = async () => undefined;

const matchAppearance = async (page: Page, appearance: AppearanceSource): Promise<void> => {
  const scheme = await appearance().catch(() => undefined);
  if (scheme !== undefined) await page.emulateMediaFeatures([{ name: "prefers-color-scheme", value: scheme }]);
};

export const chromeScreenRenderer =
  (chrome: HeadlessChrome, appearance: AppearanceSource = NO_APPEARANCE): ScreenRenderer =>
  (job) =>
    chrome.loadedPage({ url: job.url, w: job.w, h: job.h, scale: 2, timeoutMs: LOAD_TIMEOUT_MS, prepare: (page) => matchAppearance(page, appearance) }, async (page) => {
      if (job.steps !== undefined) {
        await page
          .waitForFunction("window.__unframedStateResult !== undefined || window.__unframedScreenBridge !== true", { timeout: job.steps * (STEP_TIMEOUT_MS + 1000) + LOAD_TIMEOUT_MS })
          .catch(() => undefined);
      }
      if (job.dials !== undefined && Object.keys(job.dials).length > 0) {
        await page.evaluate(`window.postMessage({ type: "unframed:dials:set", values: ${JSON.stringify(job.dials)} }, window.location.origin)`);
      }
      await sleep(SETTLE_MS);
      const snapshot = await Promise.race([
        page.evaluate("window.__unframedSnapshot ? window.__unframedSnapshot() : null").catch(() => null),
        sleep(SNAPSHOT_TIMEOUT_MS).then(() => null),
      ]);
      const rasters = await rastersOf(page);
      return isPageCopy(snapshot) ? { ...rasters, snapshot } : rasters;
    });

const preparePicture = async (page: Page, job: RasterJob, appearance: AppearanceSource): Promise<void> => {
  await matchAppearance(page, appearance);
  await page.setJavaScriptEnabled(false);
  await page.setRequestInterception(true);
  page.on("request", (request) => {
    const url = request.url();
    if (url.startsWith("data:")) return void request.continue().catch(() => undefined);
    if (url === PICTURE_PAGE) return void request.respond({ status: 200, contentType: "text/html; charset=utf-8", body: job.html }).catch(() => undefined);
    const name = url.startsWith(`${PICTURE_ORIGIN}/parts/`) ? url.slice(`${PICTURE_ORIGIN}/parts/`.length) : undefined;
    if (name === undefined || pictureFileName(`parts/${name}`) === undefined) return void request.abort("blockedbyclient").catch(() => undefined);
    void job.part(name).then(
      (bytes) =>
        bytes === undefined
          ? request.abort("blockedbyclient")
          : request.respond({ status: 200, contentType: pictureContentType(name), body: bytes }),
      () => request.abort("blockedbyclient"),
    ).catch(() => undefined);
  });
};

export const chromeScreenRasterizer =
  (chrome: HeadlessChrome, appearance: AppearanceSource = NO_APPEARANCE): ScreenRasterizer =>
  (job) =>
    chrome.loadedPage({ url: PICTURE_PAGE, w: job.w, h: job.h, scale: 2, timeoutMs: LOAD_TIMEOUT_MS, prepare: (page) => preparePicture(page, job, appearance) }, async (page) => {
      await page.evaluate("document.fonts.ready.then(() => true)").catch(() => undefined);
      return await rastersOf(page);
    });

export const chromeFrameRenderer =
  (chrome: HeadlessChrome, appearance: AppearanceSource = NO_APPEARANCE): FrameRenderer =>
  (job) =>
    chrome.loadedPage(
      { url: job.url, w: job.w, h: job.h, scale: 2, timeoutMs: FRAME_TIMEOUT_MS, withinMs: FRAME_TIMEOUT_MS, prepare: (page) => matchAppearance(page, appearance) },
      async (page) => {
        await sleep(FRAME_SETTLE_MS);
        return await pageShot(page);
      },
    );

interface ScreenSnapshotDeps {
  readonly renderer: ScreenRenderer | undefined;
  readonly rasterizer: ScreenRasterizer | undefined;
  readonly framer: FrameRenderer | undefined;
  readonly pictures: PictureStore;
  readonly read: (project: string) => Promise<ReadonlyArray<TLRecord>>;
  readonly instance: (project: string, id: string) => Promise<Instance | undefined>;
  readonly stateToken: (project: string, id: string, payload: ScreenStatePayload) => Promise<string>;
  readonly picturePort?: ((project: string, id: string) => Promise<number | undefined>) | undefined;
  readonly storageVersion?: ((project: string, id: string) => string | undefined) | undefined;
  readonly storageChanges?: ((project: string, id: string) => number | undefined) | undefined;
  readonly shown?: ((project: string, id: string) => ReadonlySet<string>) | undefined;
  readonly setPicture: (project: string, shapeId: string, key: string) => Promise<void>;
  readonly revision: (project: string, id: string) => Promise<string | undefined>;
  readonly appearance?: AppearanceSource | undefined;
  readonly lostChanged?: ((project: string, key: string, lost: PictureLost | undefined) => void) | undefined;
  readonly revertible?: ((project: string) => Promise<Iterable<string>>) | undefined;
  readonly storageSettleGapMs?: number | undefined;
}

interface ProjectScreens {
  readonly timers: Map<string, ReturnType<typeof setTimeout>>;
  readonly attempted: Map<string, string>;
  readonly settles: Map<string, { at: number; timer: ReturnType<typeof setTimeout> | undefined }>;
  readonly skipped: Set<string>;
}

export class ScreenCaptureRefused extends Error {}

interface RevisionRead {
  waiting: boolean;
  done: Promise<void>;
}

export class ScreenSnapshots {
  private readonly deps: ScreenSnapshotDeps;
  private readonly projects = new Map<string, ProjectScreens>();
  private readonly liveStates = new Map<string, boolean>();
  private readonly revisions = new Map<string, string>();
  private readonly revisionReads = new Map<string, RevisionRead>();
  private readonly latestCaptures = new Map<string, number>();
  private readonly liveTickets = new Map<string, number>();
  private readonly livePictures = new Map<string, { readonly key: string; readonly signature: string }>();
  private readonly frames = new Map<string, { readonly at: number; readonly png: Promise<Buffer | undefined> }>();
  private readonly liveKeys = new Map<string, Map<string, RecentMap<string, string>>>();
  private readonly latestRenders = new Map<string, number>();
  private readonly sweeps = new Map<string, { done: Promise<void>; started: boolean; whole: boolean }>();
  private captureCount = 0;
  private renderCount = 0;
  private queue: Promise<unknown> = Promise.resolve();

  constructor(deps: ScreenSnapshotDeps) {
    this.deps = deps;
  }

  opened(project: string, records: ReadonlyArray<TLRecord>): void {
    if (!this.projects.has(project)) {
      this.projects.set(project, { timers: new Map(), attempted: new Map(), settles: new Map(), skipped: new Set() });
      void this.sweep(project, true);
    }
    this.consider(project, records);
  }

  committed(project: string, put: ReadonlyArray<TLRecord>): void {
    if (this.projects.has(project)) this.consider(project, put);
  }

  forget(project: string): void {
    const state = this.projects.get(project);
    if (state === undefined) return;
    for (const timer of state.timers.values()) clearTimeout(timer);
    for (const settle of state.settles.values()) clearTimeout(settle.timer);
    this.projects.delete(project);
    this.liveKeys.delete(project);
    for (const of of this.latestRenders.keys()) if (of.startsWith(`${project}/`)) this.latestRenders.delete(of);
  }

  instanceChanged(instance: Instance): void {
    const key = `${instance.repository}/${instance.id}`;
    const live = instance.state === "live" && instance.proxyPort !== null;
    const was = this.liveStates.get(key) ?? false;
    this.liveStates.set(key, live);
    if (live && !was) this.reconsider(instance.repository, instance.id);
  }

  storageSettled(project: string, id: string): void {
    const state = this.projects.get(project);
    if (state === undefined) return;
    const settle = state.settles.get(id) ?? { at: -Infinity, timer: undefined };
    state.settles.set(id, settle);
    if (settle.timer !== undefined) return;
    const run = () => {
      settle.timer = undefined;
      settle.at = Date.now();
      const shown = this.deps.shown?.(project, id) ?? new Set<string>();
      for (const shape of shown) state.skipped.add(shape);
      this.reconsider(project, id, (record) => !shown.has(record.id));
    };
    const wait = settle.at + (this.deps.storageSettleGapMs ?? STORAGE_SETTLE_GAP_MS) - Date.now();
    if (wait <= 0) return run();
    settle.timer = setTimeout(run, wait);
    settle.timer.unref();
  }

  parked(project: string, shapeId: string): void {
    const state = this.projects.get(project);
    if (state === undefined || !state.skipped.delete(shapeId)) return;
    void this.deps.read(project).then(
      (records) => this.consider(project, records.filter((record) => record.id === shapeId)),
      () => undefined,
    );
  }

  touched(project: string, id: string): void {
    void this.refreshRevision(project, id).then(() => this.reconsider(project, id));
  }

  async capture(project: string, shapeId: string, sent: PageCopy): Promise<StoredCapture> {
    const shape = (await this.deps.read(project)).find((record) => record.id === shapeId);
    if (!isScreenShape(shape)) throw new ScreenCaptureRefused(`There is no Screen ${shapeId} on this canvas.`);
    const copy = { ...sent, w: fitSize(sent.w, shape.props.w), h: fitSize(sent.h, shape.props.h) };
    const of = `${project}/${shapeId}`;
    const ticket = ++this.captureCount;
    this.latestCaptures.set(of, ticket);
    this.liveTickets.set(of, ticket);
    try {
      const { html, lost: missing } = await this.storeCopy(project, copy);
      const key = pictureKey(html, copy.w, copy.h);
      this.keptLive(project, shapeId).set(key, key);
      if (!(await this.drawCopy(project, shapeId, { html, w: copy.w, h: copy.h }, key, "screen.capture"))) return { key: null };
      const lost = await this.keepLost(project, key, missing);
      const stored = lost === undefined ? { key } : { key, lost };
      await this.revisionReady(project, shape.props.instance);
      if (this.latestCaptures.get(of) !== ticket) return stored;
      const latest = (await this.deps.read(project)).find((record) => record.id === shapeId);
      const appearance = await this.appearance();
      if (isScreenShape(latest)) this.livePictures.set(of, { key, signature: this.signatureOf(project, latest, appearance) });
      await this.deps.setPicture(project, shapeId, key);
      activity("screen.capture", { project, shape: shapeId, stored: true, picture: key, w: copy.w, h: copy.h, appearance: appearance ?? "unknown" });
      logInfo(`${project}: stored a live picture of ${shapeId}`);
      return stored;
    } finally {
      if (this.latestCaptures.get(of) === ticket) this.latestCaptures.delete(of);
    }
  }

  private async drawCopy(project: string, shapeId: string, copy: { readonly html: string; readonly w: number; readonly h: number }, key: string, event: string): Promise<boolean> {
    if ((await this.deps.pictures.putHtml(project, copy.html, copy.w, copy.h)) !== key) {
      activity(event, { project, shape: shapeId, stored: false, reason: "the page copy changed while it was stored" });
      return false;
    }
    if (await this.deps.pictures.has(project, key)) return true;
    const rasterizer = this.deps.rasterizer;
    if (rasterizer === undefined) {
      activity(event, { project, shape: shapeId, stored: false, reason: "no rasterizer" });
      return false;
    }
    await this.deps.pictures.draw(project, key, async () => {
      const rasters = await rasterizer({ ...copy, part: (name) => this.deps.pictures.read(project, `parts/${name}`) }).catch((error: unknown) => {
        logError(`rasters of ${shapeId} in ${project}: ${errorText(error)}`);
        activity(event, { project, shape: shapeId, stored: false, reason: "the rasters failed", error: errorText(error) });
        return undefined;
      });
      if (rasters === undefined) logError(`${project}: could not draw the rasters of ${key}`);
      return rasters;
    });
    return true;
  }

  private keptLive(project: string, shapeId: string): RecentMap<string, string> {
    const shapes = this.liveKeys.get(project) ?? new Map<string, RecentMap<string, string>>();
    this.liveKeys.set(project, shapes);
    const known = shapes.get(shapeId);
    if (known !== undefined) return known;
    const kept = new RecentMap<string, string>(LIVE_PICTURES_KEPT, (key) => void this.dropLive(project, key));
    shapes.set(shapeId, kept);
    return kept;
  }

  private async kept(project: string): Promise<Set<string>> {
    const keys = new Set<string>(await this.deps.pictures.remembered(project));
    for (const key of (await this.deps.revertible?.(project)) ?? []) keys.add(key);
    for (const record of await this.deps.read(project)) if (isScreenShape(record) && record.props.picture !== undefined) keys.add(record.props.picture);
    for (const kept of this.liveKeys.get(project)?.values() ?? []) for (const key of kept.keys()) keys.add(key);
    for (const [of, live] of this.livePictures) if (of.startsWith(`${project}/`)) keys.add(live.key);
    return keys;
  }

  private async dropLive(project: string, key: string): Promise<void> {
    try {
      if (!(await this.kept(project)).has(key)) await this.deps.pictures.remove(project, key);
    } catch (error) {
      logError(`${project}: could not remove the picture ${key}: ${errorText(error)}`);
    }
    await this.sweep(project, false);
  }

  private sweep(project: string, whole: boolean): Promise<void> {
    const earlier = this.sweeps.get(project);
    if (earlier !== undefined && !earlier.started) {
      earlier.whole ||= whole;
      return earlier.done;
    }
    const next = { done: Promise.resolve(), started: false, whole };
    next.done = (earlier?.done ?? Promise.resolve())
      .then(async () => {
        next.started = true;
        if (next.whole) await this.forgetOldRevisions(project);
        await this.deps.pictures.sweep(project, next.whole ? await this.kept(project) : undefined);
      })
      .catch((error: unknown) => logError(`${project}: could not sweep the pictures: ${errorText(error)}`))
      .finally(() => {
        if (this.sweeps.get(project) === next) this.sweeps.delete(project);
      });
    this.sweeps.set(project, next);
    return next.done;
  }

  private async forgetOldRevisions(project: string): Promise<void> {
    const current = new Map<string, Promise<string | undefined>>();
    const revisionNow = (id: string) => {
      const known = current.get(id) ?? this.deps.revision(project, id).catch(() => undefined);
      current.set(id, known);
      return known;
    };
    await this.deps.pictures.forgetRemembered(project, async (at) => {
      if (at === undefined) return true;
      const now = await revisionNow(at.instance);
      return now !== undefined && now !== at.revision;
    });
  }

  private claimRender(of: string): number {
    const rendering = ++this.renderCount;
    this.latestRenders.set(of, rendering);
    return rendering;
  }

  private revisionOf(project: string, id: string): string {
    return this.revisions.get(`${project}/${id}`) ?? randomUUID();
  }

  private refreshRevision(project: string, id: string): Promise<void> {
    const key = `${project}/${id}`;
    const earlier = this.revisionReads.get(key);
    if (earlier?.waiting === true) return earlier.done;
    const read: RevisionRead = { waiting: true, done: Promise.resolve() };
    read.done = (earlier?.done ?? Promise.resolve())
      .then(() => {
        read.waiting = false;
        return this.deps.revision(project, id);
      })
      .catch((error: unknown) => {
        logError(`revision of ${id} in ${project}: ${errorText(error)}`);
        return undefined;
      })
      .then((revision) => {
        this.revisions.set(key, revision ?? randomUUID());
        if (this.revisionReads.get(key) === read) this.revisionReads.delete(key);
      });
    this.revisionReads.set(key, read);
    return read.done;
  }

  private async revisionReady(project: string, id: string): Promise<void> {
    const read = this.revisionReads.get(`${project}/${id}`);
    if (read !== undefined) await read.done;
    else if (!this.revisions.has(`${project}/${id}`)) await this.refreshRevision(project, id);
  }

  private appearance(): Promise<ScreenAppearance | undefined> {
    return (this.deps.appearance ?? NO_APPEARANCE)().catch(() => undefined);
  }

  appearanceChanged(): void {
    for (const project of this.projects.keys()) {
      void this.deps.read(project).then(
        (records) => this.consider(project, records),
        () => undefined,
      );
    }
  }

  private signatureOf(project: string, shape: ScreenShape, appearance: ScreenAppearance | undefined, revision = this.revisionOf(project, shape.props.instance)): string {
    const state = stateOf(shape);
    return screenSignature({
      ...state,
      instance: shape.props.instance,
      revision,
      w: shape.props.w,
      h: shape.props.h,
      dials: shape.props.dials ?? null,
      appearance,
      storage: screenHoldsState(state) ? undefined : this.deps.storageVersion?.(project, shape.props.instance),
    });
  }

  private storageChangesOf(project: string, shape: ScreenShape): number | undefined {
    return screenHoldsState(stateOf(shape)) ? undefined : this.deps.storageChanges?.(project, shape.props.instance);
  }

  private async storeCopy(project: string, copy: PageCopy): Promise<{ readonly html: string; readonly lost: PictureLost }> {
    const names: Array<string | undefined> = [];
    let frames = 0;
    for (const part of copy.parts) {
      const frame = framePart(part.url);
      if (frame !== undefined) {
        const stored = await this.storeFrame(project, frame);
        if (stored.placeholder) frames++;
        names.push(stored.name);
        continue;
      }
      names.push(part.data === null || partExtension(part.type) === undefined ? undefined : await this.deps.pictures.putPart(project, Buffer.from(part.data, "base64"), part.type));
    }
    return { html: resolvePictureParts(copy.html, names), lost: { ...lostOf(copy.lost), frames } };
  }

  private async storeFrame(project: string, frame: FramePart): Promise<{ readonly name: string | undefined; readonly placeholder: boolean }> {
    const png = await this.frameRaster(frame);
    const name = png === undefined ? undefined : await this.deps.pictures.putPart(project, png, "image/png");
    if (name !== undefined) return { name, placeholder: false };
    const placeholder = framePlaceholder(frame);
    return { name: placeholder === undefined ? undefined : await this.deps.pictures.putPart(project, placeholder, "image/png"), placeholder: placeholder !== undefined };
  }

  private async keepLost(project: string, key: string, lost: PictureLost): Promise<PictureLost | undefined> {
    const kept = lostSomething(lost) ? lost : undefined;
    if (await this.deps.pictures.putLost(project, key, kept)) this.deps.lostChanged?.(project, key, kept);
    return kept;
  }

  private frameRaster(frame: FramePart): Promise<Buffer | undefined> {
    const framer = this.deps.framer;
    if (framer === undefined || frame.w < 1 || frame.h < 1 || !/^https?:\/\//i.test(frame.url)) return Promise.resolve(undefined);
    const now = Date.now();
    for (const [key, entry] of this.frames) if (now - entry.at > FRAME_CACHE_MS) this.frames.delete(key);
    const key = `${frame.w}x${frame.h}:${frame.url}`;
    const cached = this.frames.get(key);
    if (cached !== undefined) return cached.png;
    const png = framer(frame).catch((error: unknown) => {
      logError(`frame ${frame.url}: ${errorText(error)}`);
      return undefined;
    });
    this.frames.set(key, { at: now, png });
    return png;
  }

  private reconsider(project: string, id: string, keep: (record: ScreenShape) => boolean = () => true): void {
    if (!this.projects.has(project)) return;
    void this.deps.read(project).then(
      (records) => this.consider(project, records.filter((record) => isScreenShape(record) && record.props.instance === id && keep(record))),
      () => undefined,
    );
  }

  private consider(project: string, records: ReadonlyArray<TLRecord>): void {
    const state = this.projects.get(project);
    if (state === undefined) return;
    for (const record of records) {
      if (!isScreenShape(record)) continue;
      clearTimeout(state.timers.get(record.id));
      const timer = setTimeout(() => {
        state.timers.delete(record.id);
        this.queue = this.queue
          .then(() => this.revisionReady(project, record.props.instance))
          .then(() => this.render(project, state, record.id))
          .catch((error: unknown) => logError(`picture of ${record.id} in ${project}: ${errorText(error)}`));
      }, DEBOUNCE_MS);
      timer.unref();
      state.timers.set(record.id, timer);
    }
  }

  private async storeRender(project: string, shapeId: string, shape: ScreenShape, captured: ScreenCapture): Promise<() => Promise<string | undefined>> {
    const rasters = { png: captured.png, w384: captured.w384, w128: captured.w128 };
    if (captured.snapshot === undefined) {
      const key = await this.deps.pictures.putPicture(project, { ...rasters, w: shape.props.w, h: shape.props.h });
      return async () => key;
    }
    const { html, lost } = await this.storeCopy(project, captured.snapshot);
    const copy = { html, w: captured.snapshot.w, h: captured.snapshot.h };
    const key = pictureKey(copy.html, copy.w, copy.h);
    const drawing = await this.drawCopy(project, shapeId, copy, key, "screen.picture");
    return async () => {
      if (drawing && (await this.deps.pictures.drawn(project, key, RENDER_DRAW_WAIT_MS))) {
        await this.keepLost(project, key, lost);
        return key;
      }
      activity("screen.picture", { project, shape: shapeId, picture: key, fallback: "screenshot", reason: "the page copy was not drawn" });
      return this.deps.pictures.putPicture(project, { ...rasters, ...copy });
    };
  }

  private async render(project: string, state: ProjectScreens, shapeId: string): Promise<void> {
    if (this.projects.get(project) !== state) return;
    const of = `${project}/${shapeId}`;
    const ticket = this.liveTickets.get(of);
    const shape = (await this.deps.read(project)).find((record) => record.id === shapeId);
    if (!isScreenShape(shape) || this.latestCaptures.has(of)) return;
    const appearance = await this.appearance();
    const revision = this.revisionOf(project, shape.props.instance);
    const signature = this.signatureOf(project, shape, appearance, revision);
    const storageChanges = this.storageChangesOf(project, shape);
    const keepPicture = async (key: string) => {
      this.claimRender(of);
      if (shape.props.picture !== key) await this.deps.setPicture(project, shapeId, key);
    };
    const live = this.livePictures.get(of);
    const lost = shape.props.picture !== undefined && !(await this.deps.pictures.stored(project, shape.props.picture));
    if (live !== undefined && live.signature === signature && (live.key === shape.props.picture || (lost && (await this.deps.pictures.stored(project, live.key))))) return keepPicture(live.key);
    const known = await this.deps.pictures.keyFor(project, signature);
    if (known !== undefined && (await this.deps.pictures.reuse(project, known))) return keepPicture(known);
    const renderer = this.deps.renderer;
    if (renderer === undefined || (!lost && state.attempted.get(shapeId) === signature)) return;
    const instance = await this.deps.instance(project, shape.props.instance);
    if (instance === undefined || instance.state !== "live" || instance.proxyPort === null) return;
    state.attempted.set(shapeId, signature);
    const checked = checkSavedState(shape.props);
    if ("error" in checked) return;
    const payload = checked.state;
    const token = payload === undefined ? undefined : await this.deps.stateToken(project, instance.id, payload);
    const port = screenHoldsState({ ...payload, route: shape.props.route }) ? instance.proxyPort : ((await this.deps.picturePort?.(project, instance.id)) ?? instance.proxyPort);
    const captured = await renderer({
      url: screenUrl(port, token === undefined ? shape.props.route : stateRoute(shape.props.route, token)),
      w: Math.round(shape.props.w),
      h: Math.round(shape.props.h),
      dials: shape.props.dials,
      steps: payload?.steps.length,
    });
    if (captured === undefined) activity("screen.picture", { project, shape: shapeId, ok: false, route: shape.props.route, reason: "the renderer drew nothing" });
    if (captured === undefined || this.projects.get(project) !== state) return;
    if (this.signatureOf(project, shape, appearance, revision) !== signature) return;
    if (this.storageChangesOf(project, shape) !== storageChanges) {
      if (state.attempted.get(shapeId) === signature) state.attempted.delete(shapeId);
      return;
    }
    const stored = await this.storeRender(project, shapeId, shape, captured);
    const rendering = this.claimRender(of);
    void stored()
      .then(async (key) => {
        if (key === undefined) return;
        await this.deps.pictures.remember(project, signature, key, { instance: shape.props.instance, revision });
        activity("screen.picture", { project, shape: shapeId, ok: true, picture: key, route: shape.props.route, appearance: appearance ?? "unknown" });
        logInfo(`${project}: captured a picture of ${shapeId}`);
        if (this.projects.get(project) === state && this.latestRenders.get(of) === rendering && this.liveTickets.get(of) === ticket) await this.deps.setPicture(project, shapeId, key);
      })
      .catch((error: unknown) => logError(`picture of ${shapeId} in ${project}: ${errorText(error)}`))
      .finally(() => {
        if (this.latestRenders.get(of) === rendering) this.latestRenders.delete(of);
      });
  }
}
