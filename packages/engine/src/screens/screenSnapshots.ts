import { readdir, readFile, stat } from "node:fs/promises";
import { join } from "node:path";
import type { Instance, ScreenCapturePart, ScreenSnapshot } from "@unframed/contracts";
import { framePart, type FramePart, partExtension, type ScreenAppearance, pictureContentType, pictureFileName, resolvePictureParts, screenSignature, screenSnapshotName, screenUrl, STEP_TIMEOUT_MS, stateRoute } from "@unframed/domain";
import type { TLRecord } from "@tldraw/tlschema";
import type { Page } from "puppeteer-core";
import type { HeadlessChrome } from "../artifacts/headlessChrome.ts";
import { stubSnapshotPng } from "../artifacts/snapshots.ts";
import { errorText, logError, logInfo } from "../log.ts";
import { activity } from "../activity.ts";
import type { ScreenStatePayload } from "../instances/stateTokens.ts";
import { isScreenShape, type ScreenShape } from "./firstScreen.ts";
import { pictureKey, type PictureRasters, type PictureStore } from "./pictureStore.ts";
import { scalePngs } from "./pngScale.ts";
import { screenStatePayload } from "./screenState.ts";

export const SCREEN_SNAPSHOT_FOLDER = join(".cache", "screens");

const DEBOUNCE_MS = 1000;
const SETTLE_MS = 500;
const LOAD_TIMEOUT_MS = 20_000;
const SNAPSHOT_TIMEOUT_MS = 15_000;
const FRAME_TIMEOUT_MS = 5000;
const FRAME_SETTLE_MS = 300;
const FRAME_CACHE_MS = 10_000;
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
      html: `<!doctype html><html><head><style>h1 { color: rgb(1, 2, 3); }</style></head><body><h1>Stub</h1><p>${escapeHtml(job.url)}</p></body></html>`,
      w: job.w,
      h: job.h,
      parts: [],
    },
  };
};

export const stubScreenRasterizer: ScreenRasterizer = async (job) => {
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

const viewportOf = (w: number, h: number) => ({ width: Math.max(1, Math.round(w)), height: Math.max(1, Math.round(h)), deviceScaleFactor: 2 });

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
    chrome.use(async (browser) => {
      const page = await browser.newPage();
      try {
        await matchAppearance(page, appearance);
        const viewport = viewportOf(job.w, job.h);
        await page.setViewport(viewport);
        await page.goto(job.url, { waitUntil: "load", timeout: LOAD_TIMEOUT_MS });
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
      } finally {
        await page.close().catch(() => undefined);
      }
    });

export const chromeScreenRasterizer =
  (chrome: HeadlessChrome, appearance: AppearanceSource = NO_APPEARANCE): ScreenRasterizer =>
  (job) =>
    chrome.use(async (browser) => {
      const page = await browser.newPage();
      try {
        await matchAppearance(page, appearance);
        const viewport = viewportOf(job.w, job.h);
        await page.setViewport(viewport);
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
        await page.goto(PICTURE_PAGE, { waitUntil: "load", timeout: LOAD_TIMEOUT_MS });
        await page.evaluate("document.fonts.ready.then(() => true)").catch(() => undefined);
        return await rastersOf(page);
      } finally {
        await page.close().catch(() => undefined);
      }
    });

export const chromeFrameRenderer =
  (chrome: HeadlessChrome, appearance: AppearanceSource = NO_APPEARANCE): FrameRenderer =>
  (job) =>
    chrome.use(async (browser) => {
      const page = await browser.newPage();
      const timer = sleep(FRAME_TIMEOUT_MS).then(() => undefined);
      try {
        const drawn = (async () => {
          await matchAppearance(page, appearance);
          await page.setViewport(viewportOf(job.w, job.h));
          await page.goto(job.url, { waitUntil: "load", timeout: FRAME_TIMEOUT_MS });
          await sleep(FRAME_SETTLE_MS);
          return Buffer.from(await page.screenshot({ type: "png" }));
        })();
        drawn.catch(() => undefined);
        return await Promise.race([drawn, timer]);
      } finally {
        await page.close().catch(() => undefined);
      }
    });

interface LegacySignature {
  readonly w: number;
  readonly h: number;
}

interface ScreenSnapshotDeps {
  readonly renderer: ScreenRenderer | undefined;
  readonly rasterizer: ScreenRasterizer | undefined;
  readonly framer: FrameRenderer | undefined;
  readonly pictures: PictureStore;
  readonly folder: (project: string) => Promise<string | undefined>;
  readonly read: (project: string) => Promise<ReadonlyArray<TLRecord>>;
  readonly instance: (project: string, id: string) => Promise<Instance | undefined>;
  readonly stateToken: (project: string, id: string, payload: ScreenStatePayload) => Promise<string>;
  readonly setPicture: (project: string, shapeId: string, key: string) => Promise<void>;
  readonly appearance?: AppearanceSource | undefined;
}

interface ProjectScreens {
  readonly timers: Map<string, ReturnType<typeof setTimeout>>;
  readonly attempted: Map<string, string>;
}

export class ScreenCaptureRefused extends Error {}

export class ScreenSnapshots {
  private readonly deps: ScreenSnapshotDeps;
  private readonly projects = new Map<string, ProjectScreens>();
  private readonly liveStates = new Map<string, boolean>();
  private readonly revisions = new Map<string, number>();
  private readonly firstRevision = Date.now();
  private readonly latestCaptures = new Map<string, number>();
  private readonly liveTickets = new Map<string, number>();
  private readonly livePictures = new Map<string, { readonly key: string; readonly signature: string }>();
  private readonly frames = new Map<string, { readonly at: number; readonly png: Promise<Buffer | undefined> }>();
  private captureCount = 0;
  private queue: Promise<unknown> = Promise.resolve();

  constructor(deps: ScreenSnapshotDeps) {
    this.deps = deps;
  }

  opened(project: string, records: ReadonlyArray<TLRecord>): void {
    if (!this.projects.has(project)) this.projects.set(project, { timers: new Map(), attempted: new Map() });
    this.consider(project, records);
  }

  committed(project: string, put: ReadonlyArray<TLRecord>): void {
    if (this.projects.has(project)) this.consider(project, put);
  }

  forget(project: string): void {
    const state = this.projects.get(project);
    if (state === undefined) return;
    for (const timer of state.timers.values()) clearTimeout(timer);
    this.projects.delete(project);
  }

  instanceChanged(instance: Instance): void {
    const key = `${instance.repository}/${instance.id}`;
    const live = instance.state === "live" && instance.proxyPort !== null;
    const was = this.liveStates.get(key) ?? false;
    this.liveStates.set(key, live);
    if (live && !was) this.reconsider(instance.repository, instance.id);
  }

  touched(project: string, id: string): void {
    const key = `${project}/${id}`;
    this.revisions.set(key, this.revisionOf(project, id) + 1);
    this.reconsider(project, id);
  }

  async list(project: string): Promise<ScreenSnapshot[]> {
    const folder = await this.deps.folder(project);
    if (folder === undefined) return [];
    const dir = join(folder, SCREEN_SNAPSHOT_FOLDER);
    const names = await readdir(dir).catch(() => [] as string[]);
    const found: ScreenSnapshot[] = [];
    for (const name of names) {
      if (!name.endsWith(".png")) continue;
      const bare = name.slice(0, -".png".length);
      const signature = await readFile(join(dir, `${bare}.json`), "utf8").then((text) => JSON.parse(text) as LegacySignature, () => undefined);
      const info = await stat(join(dir, name)).catch(() => undefined);
      if (signature !== undefined && info?.isFile()) found.push({ shape: `shape:${bare}`, w: signature.w, h: signature.h, at: Math.floor(info.mtimeMs) });
    }
    return found.sort((a, b) => a.at - b.at);
  }

  async capture(project: string, shapeId: string, copy: PageCopy): Promise<string | null> {
    const shape = (await this.deps.read(project)).find((record) => record.id === shapeId);
    if (!isScreenShape(shape)) throw new ScreenCaptureRefused(`There is no Screen ${shapeId} on this canvas.`);
    const shown = await this.stateHasPicture(project, shape, copy);
    if (shown !== undefined) return shown;
    const of = `${project}/${shapeId}`;
    const ticket = ++this.captureCount;
    this.latestCaptures.set(of, ticket);
    this.liveTickets.set(of, ticket);
    try {
      const html = await this.storeCopy(project, copy);
      const key = pictureKey(html, copy.w, copy.h);
      if (!(await this.deps.pictures.has(project, key))) {
        const rasterizer = this.deps.rasterizer;
        if (rasterizer === undefined) {
          activity("screen.capture", { project, shape: shapeId, stored: false, reason: "no rasterizer" });
          return null;
        }
        if ((await this.deps.pictures.putHtml(project, html, copy.w, copy.h)) !== key) {
          activity("screen.capture", { project, shape: shapeId, stored: false, reason: "the page copy changed while it was stored" });
          return null;
        }
        await this.deps.pictures.draw(project, key, async () => {
          const rasters = await rasterizer({ html, w: copy.w, h: copy.h, part: (name) => this.deps.pictures.read(project, `parts/${name}`) }).catch((error: unknown) => {
            logError(`rasters of ${shapeId} in ${project}: ${errorText(error)}`);
            activity("screen.capture", { project, shape: shapeId, stored: false, reason: "the rasters failed", error: errorText(error) });
            return undefined;
          });
          if (rasters === undefined) logError(`${project}: could not draw the rasters of ${key}`);
          return rasters;
        });
      }
      if (this.latestCaptures.get(of) !== ticket) return key;
      const latest = (await this.deps.read(project)).find((record) => record.id === shapeId);
      const appearance = await this.appearance();
      if (isScreenShape(latest)) this.livePictures.set(of, { key, signature: this.signatureOf(project, latest, appearance) });
      await this.deps.setPicture(project, shapeId, key);
      activity("screen.capture", { project, shape: shapeId, stored: true, picture: key, w: copy.w, h: copy.h, appearance: appearance ?? "unknown" });
      logInfo(`${project}: stored a live picture of ${shapeId}`);
      return key;
    } finally {
      if (this.latestCaptures.get(of) === ticket) this.latestCaptures.delete(of);
    }
  }

  private async stateHasPicture(project: string, shape: ScreenShape, copy: PageCopy): Promise<string | undefined> {
    const current = shape.props.picture;
    if (current === undefined || Math.round(copy.w) !== Math.round(shape.props.w) || Math.round(copy.h) !== Math.round(shape.props.h)) return undefined;
    const known = await this.deps.pictures.keyFor(project, this.signatureOf(project, shape, await this.appearance()));
    return known === current && (await this.deps.pictures.has(project, known)) ? known : undefined;
  }

  private revisionOf(project: string, id: string): number {
    return this.revisions.get(`${project}/${id}`) ?? this.firstRevision;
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

  private signatureOf(project: string, shape: ScreenShape, appearance: ScreenAppearance | undefined): string {
    return screenSignature({
      instance: shape.props.instance,
      revision: this.revisionOf(project, shape.props.instance),
      route: shape.props.route,
      steps: Array.isArray(shape.props.steps) ? shape.props.steps : [],
      mocks: Array.isArray(shape.props.mocks) ? shape.props.mocks : [],
      w: shape.props.w,
      h: shape.props.h,
      dials: shape.props.dials ?? null,
      appearance,
    });
  }

  private async storeCopy(project: string, copy: PageCopy): Promise<string> {
    const names: Array<string | undefined> = [];
    for (const part of copy.parts) {
      const frame = framePart(part.url);
      if (frame !== undefined) {
        names.push(await this.storeFrame(project, frame));
        continue;
      }
      names.push(part.data === null || partExtension(part.type) === undefined ? undefined : await this.deps.pictures.putPart(project, Buffer.from(part.data, "base64"), part.type));
    }
    return resolvePictureParts(copy.html, names);
  }

  private async storeFrame(project: string, frame: FramePart): Promise<string | undefined> {
    const png = await this.frameRaster(frame);
    const name = png === undefined ? undefined : await this.deps.pictures.putPart(project, png, "image/png");
    if (name !== undefined) return name;
    const placeholder = framePlaceholder(frame);
    return placeholder === undefined ? undefined : this.deps.pictures.putPart(project, placeholder, "image/png");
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

  private reconsider(project: string, id: string): void {
    if (!this.projects.has(project)) return;
    void this.deps.read(project).then(
      (records) => this.consider(project, records.filter((record) => isScreenShape(record) && record.props.instance === id)),
      () => undefined,
    );
  }

  private consider(project: string, records: ReadonlyArray<TLRecord>): void {
    const state = this.projects.get(project);
    if (state === undefined) return;
    for (const record of records) {
      if (!isScreenShape(record) || screenSnapshotName(record.id) === undefined) continue;
      clearTimeout(state.timers.get(record.id));
      const timer = setTimeout(() => {
        state.timers.delete(record.id);
        this.queue = this.queue.then(() => this.render(project, state, record.id)).catch((error: unknown) => logError(`picture of ${record.id} in ${project}: ${errorText(error)}`));
      }, DEBOUNCE_MS);
      timer.unref();
      state.timers.set(record.id, timer);
    }
  }

  private async render(project: string, state: ProjectScreens, shapeId: string): Promise<void> {
    if (this.projects.get(project) !== state) return;
    const of = `${project}/${shapeId}`;
    const ticket = this.liveTickets.get(of);
    const shape = (await this.deps.read(project)).find((record) => record.id === shapeId);
    if (!isScreenShape(shape) || this.latestCaptures.has(of)) return;
    const appearance = await this.appearance();
    const signature = this.signatureOf(project, shape, appearance);
    const live = this.livePictures.get(of);
    if (live !== undefined && live.key === shape.props.picture && live.signature === signature) return;
    const known = await this.deps.pictures.keyFor(project, signature);
    if (known !== undefined && (await this.deps.pictures.has(project, known))) {
      if (shape.props.picture !== known) await this.deps.setPicture(project, shapeId, known);
      return;
    }
    const renderer = this.deps.renderer;
    if (renderer === undefined || state.attempted.get(shapeId) === signature) return;
    const instance = await this.deps.instance(project, shape.props.instance);
    if (instance === undefined || instance.state !== "live" || instance.proxyPort === null) return;
    state.attempted.set(shapeId, signature);
    const payload = screenStatePayload(shape.props);
    const token = payload === undefined ? undefined : await this.deps.stateToken(project, instance.id, payload);
    const captured = await renderer({
      url: screenUrl(instance.proxyPort, token === undefined ? shape.props.route : stateRoute(shape.props.route, token)),
      w: Math.round(shape.props.w),
      h: Math.round(shape.props.h),
      dials: shape.props.dials,
      steps: payload?.steps.length,
    });
    if (captured === undefined) activity("screen.picture", { project, shape: shapeId, ok: false, route: shape.props.route, reason: "the renderer drew nothing" });
    if (captured === undefined || this.projects.get(project) !== state) return;
    const html = captured.snapshot === undefined ? undefined : await this.storeCopy(project, captured.snapshot);
    const key = await this.deps.pictures.putPicture(project, { html, w: captured.snapshot?.w ?? shape.props.w, h: captured.snapshot?.h ?? shape.props.h, png: captured.png, w384: captured.w384, w128: captured.w128 });
    if (key === undefined) return;
    await this.deps.pictures.remember(project, signature, key);
    activity("screen.picture", { project, shape: shapeId, ok: true, picture: key, route: shape.props.route, appearance: appearance ?? "unknown" });
    logInfo(`${project}: captured a picture of ${shapeId}`);
    if (this.liveTickets.get(of) === ticket) await this.deps.setPicture(project, shapeId, key);
  }
}
