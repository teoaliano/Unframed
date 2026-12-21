import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readdir, readFile, rm, utimes, writeFile } from "node:fs/promises";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import type { TLRecord } from "@tldraw/tlschema";
import type { Instance } from "@unframed/contracts";
import { FRAME_PART_TYPE, framePartUrl, screenSignature, STORAGE_EVENTS_PATH, STORAGE_PATH } from "@unframed/domain";
import { describe, expect, it } from "vitest";
import { stubSnapshotPng } from "../src/artifacts/snapshots.ts";
import { PICTURE_FOLDER, pictureKey, PictureStore } from "../src/screens/pictureStore.ts";
import { decodePng } from "../src/screens/pngScale.ts";
import { ScreenSnapshots } from "../src/screens/screenSnapshots.ts";
import { chromeOnMachine as chrome } from "./chrome.ts";
import { makeRepo, repoEngineEnv } from "./gitRepos.ts";
import { rawRequest, startEngine, type TestEngine } from "./harness.ts";
import type { TestRpcClient } from "./rpcClient.ts";

const POLICY = "default-src 'none'; img-src 'self' data:; style-src 'unsafe-inline'; font-src 'self' data:; sandbox";
const LOGO = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8DwHwAFBQIAX8jx0gAAAABJRU5ErkJggg==", "base64");
const KEY = /^[a-f0-9]{40}$/;

const hash = (content: Buffer | string) => createHash("sha256").update(content).digest("hex").slice(0, 40);

const eventually = async <T>(read: () => Promise<T>, accept: (value: T) => boolean, timeoutMs = 60_000): Promise<T> => {
  const started = Date.now();
  for (;;) {
    const value = await read();
    if (accept(value)) return value;
    if (Date.now() - started > timeoutMs) throw new Error(`Timed out; last value: ${JSON.stringify(value)}`);
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
};

const becomes = (rpc: TestRpcClient, project: string, id: string, state: Instance["state"]) =>
  eventually(
    () => rpc.call("instances.status", { project, id }),
    (instance) => instance.state === state,
  );

const screensOf = async (rpc: TestRpcClient, project: string) =>
  ((await rpc.call("testCanvas.read", { project })).records as any[]).filter((record) => record.typeName === "shape" && record.type === "screen");

const screenOf = async (rpc: TestRpcClient, project: string, id: string) => (await screensOf(rpc, project)).find((record) => record.id === id);

const put = (rpc: TestRpcClient, project: string, records: any[]) => rpc.call("testCanvas.apply", { project, change: { put: records, remove: [] }, origin: { kind: "server", id: "test" } });

const pictureOf = (rpc: TestRpcClient, project: string, id: string, unlike?: string) =>
  eventually(
    async () => (await screenOf(rpc, project, id))?.props.picture as string | undefined,
    (picture) => picture !== undefined && picture !== unlike,
  ) as Promise<string>;

const addRepository = async (env: Record<string, string> = {}) => {
  const root = await makeRepo();
  const engine = await startEngine({ env: await repoEngineEnv({ UNFRAMED_TEST_CANVAS: "1", ...env }) });
  const rpc = await engine.rpc();
  const added = await rpc.call("repositories.add", { path: root });
  const [screen] = await screensOf(rpc, added.name);
  return { root, engine, rpc, project: added.name as string, instance: added.instance as Instance, screen };
};

const goLive = async (rpc: TestRpcClient, project: string, instance: Instance) => {
  await becomes(rpc, project, instance.id, "stopped");
  await rpc.call("instances.demand", { project, client: "window-1", ids: [instance.id] });
  return becomes(rpc, project, instance.id, "live");
};

const store = (engine: TestEngine, project: string) => join(engine.dataDir, "output", project, ".cache", "pictures");

const captures = (engine: TestEngine) => engine.stdout().split("\n").filter((line) => line.includes(": captured a picture of ")).length;

const pngSize = (png: Buffer) => ({ width: png.readUInt32BE(16), height: png.readUInt32BE(20) });

const drawn = (engine: TestEngine, project: string, key: string) =>
  Promise.all([`${key}.png`, `${key}.w384.png`, `${key}.w128.png`].map(async (name) => (await engine.request(`/api/pictures/${encodeURIComponent(project)}/${name}`)).status));

const pixelAt = async (png: Buffer, x: number, y: number) => {
  const { width, channels, data } = await decodePng(png);
  return Array.from(data.subarray((y * width + x) * channels, (y * width + x) * channels + channels));
};

describe("Screen pictures", () => {
  it("stores each frame of a live copy as a rendered part, or a placeholder when it cannot be rendered", async () => {
    const { engine, rpc, project, screen } = await addRepository({ UNFRAMED_TEST_RENDERER: "ok" });
    const frames = [
      { url: "http://127.0.0.1:5173/preview?page=1", w: 640, h: 400 },
      { url: "http://127.0.0.1:5173/preview?render=fail", w: 640, h: 400 },
      { url: "http://127.0.0.1:5173/badge?render=fail", w: 200, h: 120 },
      { url: "", w: 640, h: 400 },
      { url: "about:blank", w: 100, h: 50 },
    ];
    const html = `<!doctype html><html><head></head><body>${frames.map((_frame, index) => `<img data-uf-stand-in="frame" src="uf-part:${index}">`).join("")}</body></html>`;
    const parts = frames.map((frame) => ({ url: framePartUrl(frame), type: FRAME_PART_TYPE, data: null }));
    const { key } = await rpc.call("screens.capture", { project, shape: screen.id, w: 1280, h: 800, html, parts });
    const rendered = stubSnapshotPng({ frame: frames[0]!.url, w: 640, h: 400 });
    const stored = await readFile(join(store(engine, project), `${key}.html`), "utf8");
    const sources = [...stored.matchAll(/src="([^"]*)"/g)].map((match) => match[1]);
    const placeholder = sources[1]!;
    expect(sources).toEqual([`parts/${hash(rendered)}.png`, placeholder, "data:,", placeholder, "data:,"]);
    expect(placeholder).toMatch(/^parts\/[0-9a-f]{40}\.png$/);
    expect(placeholder).not.toBe(sources[0]);
    const grey = await pixelAt(await readFile(join(store(engine, project), placeholder)), 0, 0);
    expect(new Set(grey.slice(0, 3)).size).toBe(1);
    expect(grey[0]).toBeGreaterThan(128);
    expect(await readFile(join(store(engine, project), sources[0]!))).toEqual(rendered);
  });

  it("stores a placeholder for every frame when there is no Chrome to render them", async () => {
    const { engine, rpc, project, screen } = await addRepository({ UNFRAMED_TEST_RENDERER: "no-chrome" });
    const parts = [{ url: framePartUrl({ url: "http://127.0.0.1:5173/preview", w: 640, h: 400 }), type: FRAME_PART_TYPE, data: null }];
    await rpc.call("screens.capture", { project, shape: screen.id, w: 1280, h: 800, html: '<!doctype html><html><head></head><body><img src="uf-part:0"></body></html>', parts });
    const names = (await readdir(join(store(engine, project), "parts"))).filter((name) => !name.endsWith(".tmp"));
    expect(names).toHaveLength(1);
    const grey = await pixelAt(await readFile(join(store(engine, project), "parts", names[0]!)), 0, 0);
    expect(new Set(grey.slice(0, 3)).size).toBe(1);
  });

  it("stores a live copy from screens.capture under the hash of its content, with its parts, and sets the Screen's picture", async () => {
    const { engine, rpc, project, screen } = await addRepository({ UNFRAMED_TEST_RENDERER: "ok" });
    const html = '<!doctype html><html><head><style>body { background: url(uf-part:1); }</style></head><body><img src="uf-part:0"><img src="uf-part:2"><img src="uf-part:3"></body></html>';
    const parts = [
      { url: "http://127.0.0.1/logo.png", type: "image/png", data: LOGO.toString("base64") },
      { url: "http://127.0.0.1/gone.png", type: "image/png", data: null },
      { url: "http://127.0.0.1/page.html", type: "text/html", data: Buffer.from("<p>no</p>").toString("base64") },
      { url: "http://127.0.0.1/logo-again.png", type: "image/png; charset=binary", data: LOGO.toString("base64") },
    ];
    const answer = await rpc.call("screens.capture", { project, shape: screen.id, w: 1280, h: 800, html, parts });
    const part = `${hash(LOGO)}.png`;
    const resolved = `<!doctype html><html><head><style>body { background: url(data:,); }</style></head><body><img src="parts/${part}"><img src="data:,"><img src="parts/${part}"></body></html>`;
    expect(answer).toEqual({ key: hash(`1280x800\n${resolved}`) });
    const key = answer.key!;
    expect((await screenOf(rpc, project, screen.id)).props.picture).toBe(key);
    expect((await readdir(join(store(engine, project), "parts"))).filter((name) => !name.endsWith(".tmp"))).toEqual([part]);
    expect(await readFile(join(store(engine, project), `${key}.html`), "utf8")).toBe(resolved);
    expect(await drawn(engine, project, key)).toEqual([200, 200, 200]);
    for (const name of [`${key}.png`, `${key}.w384.png`, `${key}.w128.png`]) expect(existsSync(join(store(engine, project), name))).toBe(true);

    const again = await rpc.call("screens.capture", { project, shape: screen.id, w: 1280, h: 800, html, parts });
    expect(again).toEqual({ key });
    await expect(rpc.call("screens.capture", { project, shape: "shape:nothing", w: 1280, h: 800, html, parts })).rejects.toMatchObject({ code: "not_found" });

    for (const [name, type] of [
      [`${key}.html`, "text/html; charset=utf-8"],
      [`${key}.png`, "image/png"],
      [`${key}.w384.png`, "image/png"],
      [`${key}.w128.png`, "image/png"],
      [`parts/${part}`, "image/png"],
    ] as const) {
      const served = await engine.request(`/api/pictures/${encodeURIComponent(project)}/${name}`);
      expect(served.status).toBe(200);
      expect(served.headers).toMatchObject({
        "content-type": type,
        "cache-control": "private, max-age=31536000, immutable",
        etag: `"${/[a-f0-9]{40}/.exec(name)![0]}"`,
        "x-content-type-options": "nosniff",
        "content-security-policy": POLICY,
      });
    }
    expect((await engine.request(`/api/pictures/${encodeURIComponent(project)}/${key}.html`)).text).toBe(resolved);
    expect((await engine.request(`/api/pictures/${encodeURIComponent(project)}/parts/${part}`)).body.equals(LOGO)).toBe(true);
    const head = await engine.request(`/api/pictures/${encodeURIComponent(project)}/${key}.png`, { method: "HEAD" });
    expect(head.status).toBe(200);
    expect(head.body.length).toBe(0);
    const cached = await engine.request(`/api/pictures/${encodeURIComponent(project)}/${key}.png`, { headers: { "if-none-match": `"${key}"` } });
    expect(cached.status).toBe(304);
    expect(cached.body.length).toBe(0);

    expect(existsSync(join(store(engine, project), "signatures"))).toBe(false);
    const signature = hash("a signature");
    for (const name of [`${"0".repeat(40)}.png`, `${key}.js`, `${key}.w256.png`, `signatures/${signature}`, `parts/${hash(LOGO)}.html`, `..%2F..%2Fcanvas.db`, `parts%2F..%2F${key}.png`, key]) {
      expect((await engine.request(`/api/pictures/${encodeURIComponent(project)}/${name}`)).status).toBe(404);
    }
    expect((await engine.request(`/api/pictures/nothing-here/${key}.png`)).status).toBe(404);
  });

  it("captures a Screen again when the canvas reports another appearance, and not when it reports the same one", { timeout: 120_000 }, async () => {
    const { engine, rpc, project, instance, screen } = await addRepository({ UNFRAMED_TEST_RENDERER: "ok" });
    await rpc.call("preferences.set", { key: "screens.appearance", value: "light" });
    await goLive(rpc, project, instance);
    await pictureOf(rpc, project, screen.id);
    await new Promise((resolve) => setTimeout(resolve, 2500));
    const counted = captures(engine);

    await rpc.call("preferences.set", { key: "screens.appearance", value: "light" });
    await new Promise((resolve) => setTimeout(resolve, 2500));
    expect(captures(engine)).toBe(counted);

    await rpc.call("preferences.set", { key: "screens.appearance", value: "dark" });
    await eventually(async () => captures(engine), (count) => count === counted + 1);
  });

  it("captures a Screen of a live Instance once, gives a second Screen with the same state the same key with no capture, and captures again when the worktree is touched", { timeout: 120_000 }, async () => {
    const { engine, rpc, project, instance, screen } = await addRepository({ UNFRAMED_TEST_RENDERER: "ok" });
    const live = await goLive(rpc, project, instance);
    const first = await pictureOf(rpc, project, screen.id);
    expect(first).toMatch(KEY);
    const drawnAt = await readFile(join(store(engine, project), `${first}.html`), "utf8");
    expect(drawnAt).toMatch(/<p>http:\/\/127\.0\.0\.1:\d+\/<\/p>/);
    expect(drawnAt).not.toContain(`127.0.0.1:${live.proxyPort}/`);
    await new Promise((resolve) => setTimeout(resolve, 2500));
    const counted = captures(engine);
    expect(counted).toBeGreaterThanOrEqual(1);

    await put(rpc, project, [{ ...screen, id: "shape:copy", x: 2000, props: { ...screen.props } }]);
    expect(await pictureOf(rpc, project, "shape:copy")).toBe(first);
    await new Promise((resolve) => setTimeout(resolve, 1500));
    expect(captures(engine)).toBe(counted);

    await put(rpc, project, [{ ...screen, id: "shape:other", x: 4000, props: { ...screen.props, route: "/settings" } }]);
    const other = await pictureOf(rpc, project, "shape:other");
    expect(other).not.toBe(first);
    expect(captures(engine)).toBe(counted + 1);

    await writeFile(join(live.worktree, "touched.txt"), "changed\n");
    await eventually(async () => captures(engine), (count) => count >= counted + 3);
    expect((await screenOf(rpc, project, screen.id)).props.picture).toBe(first);
  });

  it("keeps a Screen's picture key across an engine restart with no capture, and captures again once a file in the worktree changes", { timeout: 120_000 }, async () => {
    const { engine, rpc, project, instance, screen } = await addRepository({ UNFRAMED_TEST_RENDERER: "ok" });
    await goLive(rpc, project, instance);
    const first = await pictureOf(rpc, project, screen.id);
    await new Promise((resolve) => setTimeout(resolve, 2500));
    expect((await engine.stop()).code).toBe(0);

    const next = await startEngine({ dataDir: engine.dataDir, env: await repoEngineEnv({ UNFRAMED_TEST_CANVAS: "1", UNFRAMED_TEST_RENDERER: "ok" }) });
    const again = await next.rpc();
    const live = await goLive(again, project, instance);
    await new Promise((resolve) => setTimeout(resolve, 3000));
    expect(captures(next)).toBe(0);
    expect((await screenOf(again, project, screen.id)).props.picture).toBe(first);

    await writeFile(join(live.worktree, "src-change.txt"), "changed\n");
    await eventually(async () => captures(next), (count) => count >= 1);
  });

  it("gives the same page at another size its own key and rasters", async () => {
    const { engine, rpc, project, screen } = await addRepository({ UNFRAMED_TEST_RENDERER: "ok" });
    const html = "<!doctype html><html><head></head><body><p>Same page</p></body></html>";
    const short = await rpc.call("screens.capture", { project, shape: screen.id, w: 1280, h: 600, html, parts: [] });
    const tall = await rpc.call("screens.capture", { project, shape: screen.id, w: 1280, h: 800, html, parts: [] });
    expect(tall.key).toMatch(KEY);
    expect(tall.key).not.toBe(short.key);
    expect((await screenOf(rpc, project, screen.id)).props.picture).toBe(tall.key);
    await drawn(engine, project, short.key!);
    await drawn(engine, project, tall.key!);
    const dir = store(engine, project);
    expect((await readFile(join(dir, `${tall.key}.png`))).equals(await readFile(join(dir, `${short.key}.png`)))).toBe(false);
  });

  it("renders a live copy no larger than its Screen, whatever size the frame reports", async () => {
    const { engine, rpc, project, screen } = await addRepository({ UNFRAMED_TEST_RENDERER: "ok" });
    const html = "<!doctype html><html><head></head><body><p>Huge</p></body></html>";
    const { key } = await rpc.call("screens.capture", { project, shape: screen.id, w: 100_000, h: 100_000, html, parts: [] });
    expect(key).toBe(hash(`1280x800\n${html}`));
    expect(await drawn(engine, project, key!)).toEqual([200, 200, 200]);
    expect((await readFile(join(store(engine, project), `${key}.png`))).equals(stubSnapshotPng({ html: key, w: 1280, h: 800, variant: "full" }))).toBe(true);
  });

  it("keeps the picture of the latest live copy when an earlier one finishes after it", async () => {
    const { rpc, project, screen } = await addRepository({ UNFRAMED_TEST_RENDERER: "ok" });
    const earlier = `<!doctype html><html><head></head><body><p>${"Earlier ".repeat(5000)}</p></body></html>`;
    const later = "<!doctype html><html><head></head><body><p>Later</p></body></html>";
    const slow = rpc.call("screens.capture", { project, shape: screen.id, w: 1280, h: 800, html: earlier, parts: [] });
    await new Promise((resolve) => setTimeout(resolve, 20));
    const fast = await rpc.call("screens.capture", { project, shape: screen.id, w: 1280, h: 800, html: later, parts: [] });
    expect((await slow).key).toMatch(KEY);
    expect((await screenOf(rpc, project, screen.id)).props.picture).toBe(fast.key);
  });

  it("sets a live copy's key as soon as its page is stored, and holds a request for its rasters until they are drawn", async () => {
    const hold = join(await mkdtemp(join(tmpdir(), "unframed-raster-hold-")), "hold");
    await writeFile(hold, "");
    const { engine, rpc, project, screen } = await addRepository({ UNFRAMED_TEST_RENDERER: "ok", UNFRAMED_TEST_RASTER_HOLD: hold });
    const html = "<!doctype html><html><head></head><body><p>Held</p></body></html>";
    const { key } = await rpc.call("screens.capture", { project, shape: screen.id, w: 1280, h: 800, html, parts: [] });
    const dir = store(engine, project);
    expect((await screenOf(rpc, project, screen.id)).props.picture).toBe(key);
    expect(existsSync(join(dir, `${key}.html`))).toBe(true);
    expect(existsSync(join(dir, `${key}.w384.png`))).toBe(false);
    expect((await engine.request(`/api/pictures/${encodeURIComponent(project)}/${key}.html`)).status).toBe(200);
    let answered = false;
    const requested = drawn(engine, project, key!).finally(() => (answered = true));
    await new Promise((resolve) => setTimeout(resolve, 300));
    expect(answered).toBe(false);
    expect(existsSync(join(dir, `${key}.w384.png`))).toBe(false);
    await rm(hold);
    expect(await requested).toEqual([200, 200, 200]);
    for (const name of [`${key}.png`, `${key}.w384.png`, `${key}.w128.png`]) expect(existsSync(join(dir, name))).toBe(true);
  });

  it("keeps a live capture that lands while a headless render of the Screen's default state is still running", { timeout: 120_000 }, async () => {
    const { engine, rpc, project, instance, screen } = await addRepository({ UNFRAMED_TEST_RENDERER: "ok" });
    await goLive(rpc, project, instance);
    const first = await pictureOf(rpc, project, screen.id);
    const counted = captures(engine);
    await put(rpc, project, [{ ...(await screenOf(rpc, project, screen.id)), props: { ...screen.props, picture: first, route: "/slow-render?render-ms=3000" } }]);
    await new Promise((resolve) => setTimeout(resolve, 1500));
    const { key } = await rpc.call("screens.capture", { project, shape: screen.id, w: 1280, h: 800, html: "<!doctype html><html><head></head><body><p>Left by the person</p></body></html>", parts: [] });
    await eventually(async () => captures(engine), (count) => count > counted, 10_000);
    await new Promise((resolve) => setTimeout(resolve, 2500));
    expect((await screenOf(rpc, project, screen.id)).props.picture).toBe(key);
    expect(captures(engine)).toBe(counted + 1);
  });

  it("keeps a Screen's live picture as its own: no later render replaces it, and a copy of the Screen does not inherit it as its state's picture", { timeout: 120_000 }, async () => {
    const { engine, rpc, project, instance, screen } = await addRepository({ UNFRAMED_TEST_RENDERER: "ok" });
    await goLive(rpc, project, instance);
    const headless = await pictureOf(rpc, project, screen.id);
    const { key } = await rpc.call("screens.capture", { project, shape: screen.id, w: 1280, h: 800, html: "<!doctype html><html><head></head><body><p>Typed into</p></body></html>", parts: [] });
    await new Promise((resolve) => setTimeout(resolve, 2500));
    expect((await screenOf(rpc, project, screen.id)).props.picture).toBe(key);
    const counted = captures(engine);
    const { picture: _, ...props } = (await screenOf(rpc, project, screen.id)).props;
    await put(rpc, project, [{ ...screen, id: "shape:copy", x: 2000, props }]);
    expect(await pictureOf(rpc, project, "shape:copy")).toBe(headless);
    expect(captures(engine)).toBe(counted);
  });

  it("draws a headless render's picture from its stored copy, as a live capture of that copy would be drawn", { timeout: 120_000 }, async () => {
    const { engine, rpc, project, instance, screen } = await addRepository({ UNFRAMED_TEST_RENDERER: "ok" });
    await goLive(rpc, project, instance);
    const key = await pictureOf(rpc, project, screen.id);
    expect(await drawn(engine, project, key)).toEqual([200, 200, 200]);
    const dir = store(engine, project);
    expect(key).toBe(hash(`1280x800\n${await readFile(join(dir, `${key}.html`), "utf8")}`));
    for (const variant of ["full", "w384", "w128"] as const) {
      const name = variant === "full" ? `${key}.png` : `${key}.${variant}.png`;
      expect((await readFile(join(dir, name))).equals(stubSnapshotPng({ html: key, w: 1280, h: 800, variant }))).toBe(true);
    }
  });

  it("removes the pictures of a live Screen's older captures once four newer ones follow, unless a shape still shows one", async () => {
    const { engine, rpc, project, screen } = await addRepository({ UNFRAMED_TEST_RENDERER: "ok" });
    const capture = async (n: number) => {
      const { key } = await rpc.call("screens.capture", { project, shape: screen.id, w: 1280, h: 800, html: `<!doctype html><html><head></head><body><p>Tick ${n}</p></body></html>`, parts: [] });
      expect(await drawn(engine, project, key!)).toEqual([200, 200, 200]);
      return key!;
    };
    const first = await capture(0);
    await put(rpc, project, [{ ...screen, id: "shape:kept", x: 2000, props: { ...screen.props, picture: first } }]);
    const keys = [first];
    for (let n = 1; n < 7; n++) keys.push(await capture(n));
    const dir = store(engine, project);
    const files = (key: string) => [`${key}.html`, `${key}.png`, `${key}.w384.png`, `${key}.w128.png`].filter((name) => existsSync(join(dir, name))).length;
    await eventually(async () => keys.map(files), (counts) => counts.join() === "4,0,0,4,4,4,4", 10_000);
    expect((await screenOf(rpc, project, screen.id)).props.picture).toBe(keys.at(-1));
    expect((await engine.request(`/api/pictures/${encodeURIComponent(project)}/${keys[1]}.png`)).status).toBe(404);
  });

  it("puts a Screen an undo returned to a removed live picture back on its latest live picture", async () => {
    const { engine, rpc, project, screen } = await addRepository({ UNFRAMED_TEST_RENDERER: "ok" });
    const keys: string[] = [];
    for (let n = 0; n < 6; n++) {
      const { key } = await rpc.call("screens.capture", { project, shape: screen.id, w: 1280, h: 800, html: `<!doctype html><html><head></head><body><p>Tick ${n}</p></body></html>`, parts: [] });
      keys.push(key!);
    }
    await eventually(async () => (await drawn(engine, project, keys[0]!))[0], (status) => status === 404, 10_000);
    const now = await screenOf(rpc, project, screen.id);
    expect(now.props.picture).toBe(keys.at(-1));
    await put(rpc, project, [{ ...now, x: now.x + 50, props: { ...now.props, picture: keys[0] } }]);
    expect(await pictureOf(rpc, project, screen.id, keys[0])).toBe(keys.at(-1));
    expect(await drawn(engine, project, keys.at(-1)!)).toEqual([200, 200, 200]);
  });

  it("answers and keeps what a live copy lost, counting the frames it could only stand in for, and serves none of it", async () => {
    const { engine, rpc, project, screen } = await addRepository({ UNFRAMED_TEST_RENDERER: "ok" });
    const frames = [
      { url: "http://127.0.0.1:5173/preview?render=fail", w: 640, h: 400 },
      { url: "http://127.0.0.1:5173/pixel?render=fail", w: 1, h: 1 },
      { url: "http://127.0.0.1:5173/preview?page=1", w: 640, h: 400 },
    ];
    const html = `<!doctype html><html><head></head><body>${frames.map((_frame, index) => `<img data-uf-stand-in="frame" src="uf-part:${index}">`).join("")}</body></html>`;
    const parts = frames.map((frame) => ({ url: framePartUrl(frame), type: FRAME_PART_TYPE, data: null }));
    const sent = { sheets: ["https://cdn.example.com/theme.css"], canvases: 1, videos: 0, frames: 9 };
    const answer = await rpc.call("screens.capture", { project, shape: screen.id, w: 1280, h: 800, html, parts, lost: sent });
    const lost = { ...sent, frames: 1 };
    expect(answer).toEqual({ key: expect.stringMatching(KEY), lost });
    expect(await rpc.call("screens.pictureLost", { project, key: answer.key! })).toEqual({ lost });
    expect((await engine.request(`/api/pictures/${encodeURIComponent(project)}/${answer.key}.lost.json`)).status).toBe(404);

    const whole = await rpc.call("screens.capture", { project, shape: screen.id, w: 1280, h: 800, html: "<!doctype html><html><head></head><body><p>Whole</p></body></html>", parts: [], lost: { sheets: [], canvases: 0, videos: 0, frames: 0 } });
    expect(whole).toEqual({ key: expect.stringMatching(KEY) });
    expect(await rpc.call("screens.pictureLost", { project, key: whole.key! })).toEqual({ lost: null });
  });

  it("keeps the files of a headless render's picture that a signature remembers when the same copy leaves a live Screen's last four", { timeout: 120_000 }, async () => {
    const { engine, rpc, project, instance, screen } = await addRepository({ UNFRAMED_TEST_RENDERER: "ok" });
    await goLive(rpc, project, instance);
    const rendered = await pictureOf(rpc, project, screen.id);
    const dir = store(engine, project);
    const html = await readFile(join(dir, `${rendered}.html`), "utf8");
    expect((await rpc.call("screens.capture", { project, shape: screen.id, w: 1280, h: 800, html, parts: [] })).key).toBe(rendered);
    const keys: string[] = [];
    for (let n = 0; n < 5; n++) {
      const { key } = await rpc.call("screens.capture", { project, shape: screen.id, w: 1280, h: 800, html: `<!doctype html><html><head></head><body><p>Tick ${n}</p></body></html>`, parts: [] });
      expect(await drawn(engine, project, key!)).toEqual([200, 200, 200]);
      keys.push(key!);
    }
    await eventually(async () => existsSync(join(dir, `${keys[0]}.html`)), (found) => !found, 10_000);
    expect(await drawn(engine, project, rendered)).toEqual([200, 200, 200]);
    const counted = captures(engine);
    const { picture: _, ...props } = (await screenOf(rpc, project, screen.id)).props;
    await put(rpc, project, [{ ...screen, id: "shape:copy", x: 2000, props }]);
    expect(await pictureOf(rpc, project, "shape:copy")).toBe(rendered);
    expect(captures(engine)).toBe(counted);
  });

  it("answers what the latest capture of a copy lost, when an earlier capture of the same copy lost something else", async () => {
    const { rpc, project, screen } = await addRepository({ UNFRAMED_TEST_RENDERER: "ok" });
    const html = "<!doctype html><html><head></head><body><p>Same copy</p></body></html>";
    const capture = (lost: { sheets: string[]; canvases: number; videos: number; frames: number }) => rpc.call("screens.capture", { project, shape: screen.id, w: 1280, h: 800, html, parts: [], lost });
    const first = await capture({ sheets: ["https://cdn.example.com/theme.css"], canvases: 0, videos: 0, frames: 0 });
    const second = await capture({ sheets: [], canvases: 2, videos: 0, frames: 0 });
    expect(second).toEqual({ key: first.key, lost: { sheets: [], canvases: 2, videos: 0, frames: 0 } });
    expect(await rpc.call("screens.pictureLost", { project, key: first.key! })).toEqual({ lost: { sheets: [], canvases: 2, videos: 0, frames: 0 } });
    expect(await capture({ sheets: [], canvases: 0, videos: 0, frames: 0 })).toEqual({ key: first.key });
    expect(await rpc.call("screens.pictureLost", { project, key: first.key! })).toEqual({ lost: null });
  });

  it("logs no canvas change row for a Screen's new picture, and drops the rows earlier versions logged when the project opens", { timeout: 120_000 }, async () => {
    const { engine, rpc, project, screen } = await addRepository({ UNFRAMED_TEST_RENDERER: "ok" });
    const database = join(engine.dataDir, "output", project, "unframed.sqlite");
    const pictureRows = () => {
      const db = new DatabaseSync(database, { readOnly: true });
      try {
        return Number(db.prepare("SELECT count(*) AS n FROM canvas_changes WHERE origin_kind = 'system' AND origin_id = 'screen-picture'").get()!.n);
      } finally {
        db.close();
      }
    };
    const { key } = await rpc.call("screens.capture", { project, shape: screen.id, w: 1280, h: 800, html: "<!doctype html><html><head></head><body><p>Pictured</p></body></html>", parts: [] });
    expect((await screenOf(rpc, project, screen.id)).props.picture).toBe(key);
    expect(pictureRows()).toBe(0);
    expect((await engine.stop()).code).toBe(0);

    const db = new DatabaseSync(database);
    db.prepare("INSERT INTO canvas_changes (clock, origin_kind, origin_id, at, put, removed) VALUES (?, 'system', 'screen-picture', ?, ?, '[]')").run(1_000_000, new Date().toISOString(), JSON.stringify([screen.id]));
    db.close();
    expect(pictureRows()).toBe(1);
    const next = await startEngine({ dataDir: engine.dataDir, env: await repoEngineEnv({ UNFRAMED_TEST_CANVAS: "1", UNFRAMED_TEST_RENDERER: "ok" }) });
    expect((await screenOf(await next.rpc(), project, screen.id)).props.picture).toBe(key);
    expect(pictureRows()).toBe(0);
  });

  it("does not capture a Screen whose Instance never runs", async () => {
    const { engine, rpc, project, instance, screen } = await addRepository({ UNFRAMED_TEST_RENDERER: "ok" });
    await becomes(rpc, project, instance.id, "stopped");
    await new Promise((resolve) => setTimeout(resolve, 2000));
    expect((await screenOf(rpc, project, screen.id)).props.picture).toBeUndefined();
    expect(captures(engine)).toBe(0);
  });
});

if (chrome === undefined) console.log("  Screen picture tests with Chrome skipped: no Chrome, Chromium, Edge or Brave on this machine");

describe("Screen pictures while the worktree revision is still being read", () => {
  it("keeps a live capture taken while the revision is read, instead of drawing the Screen again once it is known", async () => {
    const rasters = { png: Buffer.alloc(1), w384: Buffer.alloc(1), w128: Buffer.alloc(1) };
    const remembered = new Map<string, string>();
    const reads: Array<(revision: string) => void> = [];
    let renders = 0;
    let picture: string | undefined;
    const screen = { typeName: "shape", type: "screen", id: "shape:live", props: { instance: "instance-1", route: "/", w: 1280, h: 800 } };
    const pictures = {
      has: async () => true,
      reuse: async () => true,
      stored: async () => true,
      putPart: async () => "part",
      putHtml: async (_project: string, html: string, w: number, h: number) => pictureKey(html, w, h),
      draw: async () => undefined,
      remembered: async () => new Set(remembered.values()),
      forgetRemembered: async () => undefined,
      sweep: async () => undefined,
      putLost: async () => undefined,
      keyFor: async (_project: string, signature: string) => remembered.get(signature),
      remember: async (_project: string, signature: string, key: string) => void remembered.set(signature, key),
      putPicture: async () => "f".repeat(40),
      read: async () => undefined,
    } as unknown as PictureStore;
    const screens = new ScreenSnapshots({
      renderer: async () => {
        renders += 1;
        return rasters;
      },
      rasterizer: async () => rasters,
      framer: undefined,
      pictures,
      read: async () => [{ ...screen, props: { ...screen.props, picture } }] as unknown as TLRecord[],
      instance: async () => ({ id: "instance-1", state: "live", proxyPort: 1 }) as Instance,
      stateToken: async () => "token",
      setPicture: async (_project, _shape, key) => {
        picture = key;
      },
      revision: () => new Promise<string>((resolve) => reads.push(resolve)),
    });
    screens.opened("project", []);
    screens.touched("project", "instance-1");
    await eventually(async () => reads.length, (count) => count >= 1);
    screens.touched("project", "instance-1");
    const captured = screens.capture("project", screen.id, { w: 1280, h: 800, html: "<p>Live</p>", parts: [] });
    await new Promise((resolve) => setTimeout(resolve, 100));
    reads[0]!("revision-1");
    await eventually(async () => reads.length, (count) => count >= 2);
    reads[1]!("revision-2");
    const { key } = await captured;
    expect(picture).toBe(key);
    await new Promise((resolve) => setTimeout(resolve, 1600));
    expect(renders).toBe(0);
    expect(picture).toBe(key);
  });

  it("finishes a live capture while the worktree keeps changing faster than its revision is read", async () => {
    const rasters = { png: Buffer.alloc(1), w384: Buffer.alloc(1), w128: Buffer.alloc(1) };
    const screen = { typeName: "shape", type: "screen", id: "shape:busy", props: { instance: "instance-1", route: "/", w: 1280, h: 800 } };
    const pictures = { has: async () => true, stored: async () => true, keyFor: async () => undefined, remember: async () => undefined, forgetRemembered: async () => undefined, putLost: async () => undefined, putHtml: async (_project: string, html: string, w: number, h: number) => pictureKey(html, w, h) } as unknown as PictureStore;
    let reads = 0;
    const screens = new ScreenSnapshots({
      renderer: undefined,
      rasterizer: async () => rasters,
      framer: undefined,
      pictures,
      read: async () => [screen] as unknown as TLRecord[],
      instance: async () => undefined,
      stateToken: async () => "token",
      setPicture: async () => undefined,
      revision: () => new Promise<string>((resolve) => setTimeout(() => resolve(`revision-${++reads}`), 50)),
    });
    screens.touched("project", "instance-1");
    const touches = setInterval(() => screens.touched("project", "instance-1"), 30);
    try {
      const finished = await Promise.race([
        screens.capture("project", screen.id, { w: 1280, h: 800, html: "<p>Busy</p>", parts: [] }).then(() => "finished"),
        new Promise((resolve) => setTimeout(() => resolve("still waiting"), 2000)),
      ]);
      expect(finished).toBe("finished");
    } finally {
      clearInterval(touches);
    }
  });
});

describe("Screens queued for a picture", () => {
  it("draws a picture of a Screen whose shape id is not a plain name", async () => {
    const rasters = { png: Buffer.alloc(1), w384: Buffer.alloc(1), w128: Buffer.alloc(1) };
    const screen = { typeName: "shape", type: "screen", id: "shape:imported/screen.1 ü", props: { instance: "instance-1", route: "/", w: 1280, h: 800 } };
    const pictures = {
      has: async () => false,
      keyFor: async () => undefined,
      remember: async () => undefined,
      putPicture: async () => "f".repeat(40),
      remembered: async () => new Set(),
      forgetRemembered: async () => undefined,
      sweep: async () => undefined,
    } as unknown as PictureStore;
    const set: Array<[string, string]> = [];
    const screens = new ScreenSnapshots({
      renderer: async () => rasters,
      rasterizer: undefined,
      framer: undefined,
      pictures,
      read: async () => [screen] as unknown as TLRecord[],
      instance: async () => ({ id: "instance-1", state: "live", proxyPort: 1 }) as Instance,
      stateToken: async () => "token",
      setPicture: async (_project, shape, key) => void set.push([shape, key]),
      revision: async () => "revision-1",
    });
    screens.opened("project", [screen as unknown as TLRecord]);
    await eventually(async () => set.length, (count) => count >= 1, 5000);
    expect(set).toEqual([[screen.id, "f".repeat(40)]]);
    screens.forget("project");
  });

  it("keeps a headless render's page copy, with its screenshot as the rasters, when the copy cannot be drawn", async () => {
    const folder = await mkdtemp(join(tmpdir(), "unframed-pictures-"));
    const pictures = new PictureStore(async () => folder);
    const rasters = { png: stubSnapshotPng({ variant: "full" }), w384: stubSnapshotPng({ variant: "w384" }), w128: stubSnapshotPng({ variant: "w128" }) };
    const html = "<!doctype html><html><head></head><body><p>Copy</p></body></html>";
    const screen = { typeName: "shape", type: "screen", id: "shape:screen", props: { instance: "instance-1", route: "/", w: 1280, h: 800 } };
    const set: string[] = [];
    const screens = new ScreenSnapshots({
      renderer: async () => ({ ...rasters, snapshot: { html, w: 1280, h: 800, parts: [], lost: { sheets: ["https://cdn.example.com/theme.css"], canvases: 0, videos: 0 } } }),
      rasterizer: async () => {
        throw new Error("the rasteriser crashed");
      },
      framer: undefined,
      pictures,
      read: async () => [screen] as unknown as TLRecord[],
      instance: async () => ({ id: "instance-1", state: "live", proxyPort: 1 }) as Instance,
      stateToken: async () => "token",
      setPicture: async (_project, _shape, key) => void set.push(key),
      revision: async () => "revision-1",
    });
    screens.opened("project", [screen as unknown as TLRecord]);
    await eventually(async () => set.length, (count) => count >= 1, 10_000);
    screens.forget("project");
    const key = hash(`1280x800\n${html}`);
    expect(set).toEqual([key]);
    expect(await pictures.has("project", key)).toBe(true);
    expect(await readFile(join(folder, PICTURE_FOLDER, `${key}.html`), "utf8")).toBe(html);
    expect((await readFile(join(folder, PICTURE_FOLDER, `${key}.png`))).equals(rasters.png)).toBe(true);
    expect(await pictures.lost("project", key)).toBeUndefined();
  });

  it("goes on to the next Screen's picture while the rasters of one Screen's copy are still being drawn", async () => {
    const folder = await mkdtemp(join(tmpdir(), "unframed-pictures-"));
    const pictures = new PictureStore(async () => folder);
    const rasters = { png: stubSnapshotPng({ variant: "full" }), w384: stubSnapshotPng({ variant: "w384" }), w128: stubSnapshotPng({ variant: "w128" }) };
    const slow = { typeName: "shape", type: "screen", id: "shape:slow", props: { instance: "instance-1", route: "/slow", w: 1280, h: 800 } };
    const quick = { ...slow, id: "shape:quick", props: { ...slow.props, route: "/quick" } };
    let release: () => void = () => undefined;
    const held = new Promise<void>((resolve) => (release = resolve));
    const set: string[] = [];
    const screens = new ScreenSnapshots({
      renderer: async (job) => ({ ...rasters, snapshot: { html: `<!doctype html><html><head></head><body><p>${job.url}</p></body></html>`, w: 1280, h: 800, parts: [] } }),
      rasterizer: async (job) => {
        if (job.html.includes("/slow")) await held;
        return rasters;
      },
      framer: undefined,
      pictures,
      read: async () => [slow, quick] as unknown as TLRecord[],
      instance: async () => ({ id: "instance-1", state: "live", proxyPort: 1 }) as Instance,
      stateToken: async () => "token",
      setPicture: async (_project, shape) => void set.push(shape),
      revision: async () => "revision-1",
    });
    try {
      screens.opened("project", [slow, quick] as unknown as TLRecord[]);
      await eventually(async () => set, (shapes) => shapes.includes(quick.id), 10_000);
      expect(set).toEqual([quick.id]);
      release();
      await eventually(async () => set, (shapes) => shapes.includes(slow.id), 10_000);
    } finally {
      release();
      screens.forget("project");
    }
  });

  it("draws a Screen with no state through the picture port, and a Screen frozen to a restore route through the main proxy port, as the canvas holds it", async () => {
    const folder = await mkdtemp(join(tmpdir(), "unframed-pictures-"));
    const pictures = new PictureStore(async () => folder);
    const rasters = { png: stubSnapshotPng({ variant: "full" }), w384: stubSnapshotPng({ variant: "w384" }), w128: stubSnapshotPng({ variant: "w128" }) };
    const parked = { typeName: "shape", type: "screen", id: "shape:parked", props: { instance: "instance-1", route: "/parked", w: 1280, h: 800 } };
    const frozen = { ...parked, id: "shape:frozen", props: { ...parked.props, route: `/frozen?__unframed_restore=s_${"0".repeat(32)}` } };
    const drawn = new Map<string, string>();
    const set: string[] = [];
    const screens = new ScreenSnapshots({
      renderer: async (job) => {
        drawn.set(job.url.includes("/frozen") ? frozen.id : parked.id, job.url);
        return { ...rasters, snapshot: { html: `<!doctype html><html><head></head><body><p>${job.url}</p></body></html>`, w: 1280, h: 800, parts: [] } };
      },
      rasterizer: async () => rasters,
      framer: undefined,
      pictures,
      read: async () => [parked, frozen] as unknown as TLRecord[],
      instance: async () => ({ id: "instance-1", state: "live", proxyPort: 4101 }) as Instance,
      stateToken: async () => "token",
      picturePort: async () => 4102,
      setPicture: async (_project, shape) => void set.push(shape),
      revision: async () => "revision-1",
    });
    try {
      screens.opened("project", [parked, frozen] as unknown as TLRecord[]);
      await eventually(async () => set, (shapes) => shapes.includes(parked.id) && shapes.includes(frozen.id), 10_000);
      expect(drawn.get(parked.id)).toContain("127.0.0.1:4102/parked");
      expect(drawn.get(frozen.id)).toContain("127.0.0.1:4101/frozen");
    } finally {
      screens.forget("project");
    }
  });

  it.each([
    ["gave the Screen a picture it already knew", false],
    ["found the Screen already showing the picture it knew", true],
  ])("does not put back an earlier render's picture once a later pass %s", async (_case, shown) => {
    const folder = await mkdtemp(join(tmpdir(), "unframed-pictures-"));
    const pictures = new PictureStore(async () => folder);
    const rasters = { png: stubSnapshotPng({ variant: "full" }), w384: stubSnapshotPng({ variant: "w384" }), w128: stubSnapshotPng({ variant: "w128" }) };
    const slow = { typeName: "shape", type: "screen", id: "shape:screen", props: { instance: "instance-1", route: "/slow", w: 1280, h: 800 } };
    let shape = slow;
    const known = (await pictures.putPicture("project", { ...rasters, html: "<p>Known</p>", w: 1280, h: 800 }))!;
    await pictures.remember("project", screenSignature({ instance: "instance-1", revision: "revision-1", route: "/known", w: 1280, h: 800 }), known, { instance: "instance-1", revision: "revision-1" });
    let release: () => void = () => undefined;
    const held = new Promise<void>((resolve) => (release = resolve));
    const set: string[] = [];
    const screens = new ScreenSnapshots({
      renderer: async (job) => ({ ...rasters, snapshot: { html: `<!doctype html><html><head></head><body><p>${job.url}</p></body></html>`, w: 1280, h: 800, parts: [] } }),
      rasterizer: async () => {
        await held;
        return rasters;
      },
      framer: undefined,
      pictures,
      read: async () => [shape] as unknown as TLRecord[],
      instance: async () => ({ id: "instance-1", state: "live", proxyPort: 1 }) as Instance,
      stateToken: async () => "token",
      setPicture: async (_project, _shape, key) => {
        set.push(key);
        shape = { ...shape, props: { ...shape.props, picture: key } } as typeof slow;
      },
      revision: async () => "revision-1",
    });
    try {
      screens.opened("project", [slow as unknown as TLRecord]);
      await new Promise((resolve) => setTimeout(resolve, 1500));
      shape = { ...slow, props: { ...slow.props, route: "/known", ...(shown ? { picture: known } : {}) } };
      screens.committed("project", [shape as unknown as TLRecord]);
      if (shown) await new Promise((resolve) => setTimeout(resolve, 1500));
      else await eventually(async () => set, (keys) => keys.length >= 1, 5000);
      release();
      await new Promise((resolve) => setTimeout(resolve, 500));
      expect(set).toEqual(shown ? [] : [known]);
    } finally {
      release();
      screens.forget("project");
    }
  });
});

describe("the picture store's sweep", () => {
  const old = new Date(Date.now() - 60 * 60_000);
  const age = async (dir: string) => {
    for (const name of await readdir(dir, { recursive: true })) await utimes(join(dir, name), old, old);
  };
  const rasters = { png: stubSnapshotPng({ variant: "full" }), w384: stubSnapshotPng({ variant: "w384" }), w128: stubSnapshotPng({ variant: "w128" }) };
  const page = (text: string, part?: string) => `<!doctype html><html><head></head><body><p>${text}</p>${part === undefined ? "" : `<img src="parts/${part}">`}</body></html>`;
  const screensOver = (pictures: PictureStore, records: () => unknown[], set: (shape: string, key: string) => void = () => undefined) =>
    new ScreenSnapshots({
      renderer: undefined,
      rasterizer: async () => rasters,
      framer: undefined,
      pictures,
      read: async () => records() as TLRecord[],
      instance: async () => undefined,
      stateToken: async () => "token",
      setPicture: async (_project, shape, key) => set(shape, key),
      revision: async () => "revision-1",
    });

  it("removes, when a project opens, the pictures no shape shows and no signature remembers, the parts no kept copy names, and leftover temporary files, once they are old", async () => {
    const folder = await mkdtemp(join(tmpdir(), "unframed-pictures-"));
    const dir = join(folder, PICTURE_FOLDER);
    const pictures = new PictureStore(async () => folder);
    const part = (n: number) => pictures.putPart("project", Buffer.from(`part ${n}`), "image/png") as Promise<string>;
    const [shownPart, rememberedPart, sharedPart, orphanPart] = await Promise.all([1, 2, 3, 4].map(part));
    const put = (html: string) => pictures.putPicture("project", { ...rasters, html, w: 1280, h: 800 }) as Promise<string>;
    const shown = await put(page("shown", shownPart) + `<img src="parts/${sharedPart}">`);
    const remembered = await put(page("remembered", rememberedPart));
    const dropped = await put(page("dropped", sharedPart));
    const unseen = await put(page("unseen", orphanPart));
    await pictures.putLost("project", dropped, { sheets: [], canvases: 1, videos: 0, frames: 0 });
    await pictures.remember("project", "a signature", remembered, { instance: "instance-1", revision: "revision-1" });
    await writeFile(join(dir, `${shown}.html.1.2.tmp`), "half");
    await mkdir(join(dir, "parts"), { recursive: true });
    await writeFile(join(dir, "parts", "leftover.tmp"), "half");
    await age(dir);
    const fresh = await put(page("written a moment ago"));
    const records = [{ typeName: "shape", type: "screen", id: "shape:screen", props: { instance: "instance-1", route: "/", w: 1280, h: 800, picture: shown } }];
    const screens = screensOver(pictures, () => records);
    screens.opened("project", records as unknown as TLRecord[]);
    const files = (key: string) => [`${key}.html`, `${key}.png`, `${key}.w384.png`, `${key}.w128.png`, `${key}.lost.json`].filter((name) => existsSync(join(dir, name))).length;
    await eventually(async () => [shown, remembered, dropped, unseen, fresh].map(files).join(), (counts) => counts === "4,4,0,0,4", 5000);
    expect((await readdir(join(dir, "parts"))).sort()).toEqual([shownPart, rememberedPart, sharedPart].sort());
    expect((await readdir(dir)).filter((name) => name.endsWith(".tmp"))).toEqual([]);
    expect(await pictures.keyFor("project", "a signature")).toBe(remembered);
    screens.forget("project");
  });

  it("forgets, when a project opens, the signatures of a code revision the Instance has moved past, and removes the pictures only they kept", async () => {
    const folder = await mkdtemp(join(tmpdir(), "unframed-pictures-"));
    const dir = join(folder, PICTURE_FOLDER);
    const pictures = new PictureStore(async () => folder);
    let revision = "revision-1";
    let picture: string | undefined;
    const records = () => [{ typeName: "shape", type: "screen", id: "shape:screen", props: { instance: "instance-1", route: "/", w: 1280, h: 800, picture } }] as unknown as TLRecord[];
    const screens = () =>
      new ScreenSnapshots({
        renderer: async () => ({ ...rasters, snapshot: { html: page(`drawn at ${revision}`), w: 1280, h: 800, parts: [] } }),
        rasterizer: async () => rasters,
        framer: undefined,
        pictures,
        read: async () => records(),
        instance: async () => ({ id: "instance-1", state: "live", proxyPort: 4000 }) as Instance,
        stateToken: async () => "token",
        setPicture: async (_project, _shape, key) => void (picture = key),
        revision: async () => revision,
      });
    const first = screens();
    first.opened("project", records());
    const older = (await eventually(async () => picture, (key) => key !== undefined, 10_000))!;
    revision = "revision-2";
    first.touched("project", "instance-1");
    const newer = (await eventually(async () => picture, (key) => key !== undefined && key !== older, 10_000))!;
    expect(await readdir(join(dir, "signatures"))).toHaveLength(2);
    first.forget("project");
    await age(dir);

    const second = screens();
    second.opened("project", records());
    const files = (key: string) => [`${key}.html`, `${key}.png`, `${key}.w384.png`, `${key}.w128.png`].filter((name) => existsSync(join(dir, name))).length;
    await eventually(async () => [older, newer].map(files).join(), (counts) => counts === "0,4", 5000);
    expect(await readdir(join(dir, "signatures"))).toHaveLength(1);
    expect(await pictures.remembered("project")).toEqual(new Set([newer]));
    second.forget("project");
  });

  it("keeps the files of a picture a render reuses from a signature the sweep forgets before the Screen shows it", async () => {
    const folder = await mkdtemp(join(tmpdir(), "unframed-pictures-"));
    const dir = join(folder, PICTURE_FOLDER);
    let forgetting: () => void = () => undefined;
    let swept: () => void = () => undefined;
    const forgetHeld = new Promise<void>((resolve) => (forgetting = resolve));
    const sweepDone = new Promise<void>((resolve) => (swept = resolve));
    const pictures = new (class extends PictureStore {
      override async forgetRemembered(project: string, stale: Parameters<PictureStore["forgetRemembered"]>[1]) {
        await forgetHeld;
        return super.forgetRemembered(project, stale);
      }
      override async sweep(project: string, keep?: ReadonlySet<string>) {
        await super.sweep(project, keep);
        swept();
      }
    })(async () => folder);
    const reused = (await pictures.putPicture("project", { ...rasters, html: page("reused"), w: 1280, h: 800 }))!;
    const signature = screenSignature({ instance: "instance-1", revision: "revision-1", route: "/", w: 1280, h: 800 });
    await mkdir(join(dir, "signatures"), { recursive: true });
    await writeFile(join(dir, "signatures", hash(signature)), reused);
    await age(dir);
    let picture: string | undefined;
    let showing: () => void = () => undefined;
    let shown: () => void = () => undefined;
    const showHeld = new Promise<void>((resolve) => (shown = resolve));
    const asked = new Promise<void>((resolve) => (showing = resolve));
    const records = () => [{ typeName: "shape", type: "screen", id: "shape:screen", props: { instance: "instance-1", route: "/", w: 1280, h: 800, picture } }];
    const screens = new ScreenSnapshots({
      renderer: undefined,
      rasterizer: async () => rasters,
      framer: undefined,
      pictures,
      read: async () => records() as unknown as TLRecord[],
      instance: async () => undefined,
      stateToken: async () => "token",
      setPicture: async (_project, _shape, key) => {
        showing();
        await showHeld;
        picture = key;
      },
      revision: async () => "revision-1",
    });
    try {
      screens.opened("project", records() as unknown as TLRecord[]);
      await asked;
      forgetting();
      await sweepDone;
      shown();
      await eventually(async () => picture, (key) => key !== undefined, 5000);
      expect(picture).toBe(reused);
      expect(await pictures.has("project", reused)).toBe(true);
      expect(existsSync(join(dir, `${reused}.html`))).toBe(true);
    } finally {
      forgetting();
      shown();
      screens.forget("project");
    }
  });

  it("keeps a part a capture reuses while a sweep that found it old and unnamed is removing it", async () => {
    const folder = await mkdtemp(join(tmpdir(), "unframed-pictures-"));
    const pictures = new PictureStore(async () => folder);
    const bytes = Buffer.from("a part a capture reuses");
    const name = (await pictures.putPart("project", bytes, "image/png"))!;
    const path = join(folder, PICTURE_FOLDER, "parts", name);
    for (let round = 0; round < 60; round++) {
      await utimes(path, old, old);
      const sweeping = pictures.sweep("project");
      for (let tick = 0; tick < round % 12; tick++) await new Promise((resolve) => setImmediate(resolve));
      expect(await pictures.putPart("project", bytes, "image/png")).toBe(name);
      await sweeping;
      expect(existsSync(path)).toBe(true);
    }
  });

  it("removes the parts only a live Screen's dropped capture named once four newer captures follow", async () => {
    const folder = await mkdtemp(join(tmpdir(), "unframed-pictures-"));
    const dir = join(folder, PICTURE_FOLDER);
    const pictures = new PictureStore(async () => folder);
    let picture: string | undefined;
    const screen = () => [{ typeName: "shape", type: "screen", id: "shape:live", props: { instance: "instance-1", route: "/", w: 1280, h: 800, picture } }];
    const screens = screensOver(pictures, screen, (_shape, key) => void (picture = key));
    screens.opened("project", []);
    const unshown = (await pictures.putPicture("project", { ...rasters, html: page("deleted Screen"), w: 1280, h: 800 }))!;
    const canvas = (n: number) => ({ url: `http://127.0.0.1/canvas-${n}.png`, type: "image/png", data: Buffer.from(`canvas ${n}`).toString("base64") });
    const capture = async (n: number) => {
      const { key } = await screens.capture("project", "shape:live", { html: `<!doctype html><html><head></head><body><p>Tick ${n}</p><img src="uf-part:0"></body></html>`, w: 1280, h: 800, parts: [canvas(n)] });
      expect(await pictures.drawn("project", key!, 5000)).toBe(true);
      return key!;
    };
    await capture(0);
    await age(dir);
    for (let n = 1; n < 5; n++) await capture(n);
    const partOf = (n: number) => `${hash(Buffer.from(`canvas ${n}`))}.png`;
    await eventually(async () => (await readdir(join(dir, "parts"))).sort().join(), (names) => names === [1, 2, 3, 4].map(partOf).sort().join(), 5000);
    expect(await pictures.has("project", unshown)).toBe(true);
    screens.forget("project");
  });
});

describe("a Screen whose saved state fails the checks", () => {
  it("gets no picture and no state token, so no picture shows a state other than the one it names", async () => {
    const rasters = { png: Buffer.alloc(1), w384: Buffer.alloc(1), w128: Buffer.alloc(1) };
    const broken = { typeName: "shape", type: "screen", id: "shape:broken", props: { instance: "instance-1", route: "/app", w: 1280, h: 800, state: "an empty list", steps: [{ action: "teleport" }], mocks: [{ url: "/api/items", body: [] }] } };
    const sound = { ...broken, id: "shape:sound", props: { ...broken.props, steps: [{ action: "wait", target: { text: "No items yet" } }] } };
    const pictures = { has: async () => false, keyFor: async () => undefined, remember: async () => undefined, putPicture: async () => "f".repeat(40), remembered: async () => new Set(), forgetRemembered: async () => undefined, sweep: async () => undefined } as unknown as PictureStore;
    const rendered: string[] = [];
    const tokens: unknown[] = [];
    const set: string[] = [];
    const screens = new ScreenSnapshots({
      renderer: async (job) => {
        rendered.push(job.url);
        return rasters;
      },
      rasterizer: undefined,
      framer: undefined,
      pictures,
      read: async () => [broken, sound] as unknown as TLRecord[],
      instance: async () => ({ id: "instance-1", state: "live", proxyPort: 1 }) as Instance,
      stateToken: async (_project, _id, payload) => {
        tokens.push(payload);
        return "token";
      },
      setPicture: async (_project, shape) => void set.push(shape),
      revision: async () => "revision-1",
    });
    screens.opened("project", [broken, sound] as unknown as TLRecord[]);
    await eventually(async () => set.length, (count) => count >= 1, 5000);
    await new Promise((resolve) => setTimeout(resolve, 1500));
    expect(set).toEqual([sound.id]);
    expect(rendered).toHaveLength(1);
    expect(tokens).toEqual([{ steps: sound.props.steps, mocks: [{ url: "/api/items", status: 200, headers: { "content-type": "application/json" }, body: "[]", delay: 0 }] }]);
    screens.forget("project");
  });
});

describe("a Screen pictured while its branch's shared storage changes", () => {
  it("keeps no picture drawn while the storage changed under it, and draws the Screen again with the storage that settled", async () => {
    const rasters = { png: Buffer.alloc(1), w384: Buffer.alloc(1), w128: Buffer.alloc(1) };
    const parked = { typeName: "shape", type: "screen", id: "shape:parked", props: { instance: "instance-1", route: "/token", w: 1280, h: 800 } };
    const remembered: string[] = [];
    const pictures = { has: async () => false, keyFor: async () => undefined, remember: async (_project: string, signature: string) => void remembered.push(signature), putPicture: async () => "f".repeat(40), remembered: async () => new Set(), forgetRemembered: async () => undefined, sweep: async () => undefined } as unknown as PictureStore;
    let version: string | undefined;
    let renders = 0;
    const set: string[] = [];
    const screens = new ScreenSnapshots({
      renderer: async () => {
        renders += 1;
        if (renders === 1) version = "run:1";
        return rasters;
      },
      rasterizer: undefined,
      framer: undefined,
      pictures,
      read: async () => [parked] as unknown as TLRecord[],
      instance: async () => ({ id: "instance-1", state: "live", proxyPort: 1 }) as Instance,
      stateToken: async () => "token",
      storageVersion: () => version,
      setPicture: async (_project, shape) => void set.push(shape),
      revision: async () => "revision-1",
    });
    screens.opened("project", [parked] as unknown as TLRecord[]);
    await eventually(async () => renders, (count) => count >= 1, 5000);
    await new Promise((resolve) => setTimeout(resolve, 1500));
    expect(set).toEqual([]);
    expect(remembered).toEqual([]);
    screens.storageSettled("project", "instance-1");
    await eventually(async () => set.length, (count) => count >= 1, 5000);
    expect(renders).toBe(2);
    expect(remembered).toHaveLength(1);
    expect(remembered[0]).toContain("run:1");
    screens.forget("project");
  });

  it("keeps no picture drawn while the storage changed and came back to what it held, since the page may have loaded in between", async () => {
    const rasters = { png: Buffer.alloc(1), w384: Buffer.alloc(1), w128: Buffer.alloc(1) };
    const parked = { typeName: "shape", type: "screen", id: "shape:parked", props: { instance: "instance-1", route: "/token", w: 1280, h: 800 } };
    const remembered: string[] = [];
    const pictures = { has: async () => false, keyFor: async () => undefined, remember: async (_project: string, signature: string) => void remembered.push(signature), putPicture: async () => "f".repeat(40), remembered: async () => new Set(), forgetRemembered: async () => undefined, sweep: async () => undefined } as unknown as PictureStore;
    let changes = 0;
    let renders = 0;
    const set: string[] = [];
    const screens = new ScreenSnapshots({
      renderer: async () => {
        renders += 1;
        if (renders === 1) changes += 2;
        return rasters;
      },
      rasterizer: undefined,
      framer: undefined,
      pictures,
      read: async () => [parked] as unknown as TLRecord[],
      instance: async () => ({ id: "instance-1", state: "live", proxyPort: 1 }) as Instance,
      stateToken: async () => "token",
      storageVersion: () => "signed-in",
      storageChanges: () => changes,
      setPicture: async (_project, shape) => void set.push(shape),
      revision: async () => "revision-1",
    });
    screens.opened("project", [parked] as unknown as TLRecord[]);
    await eventually(async () => renders, (count) => count >= 1, 5000);
    await new Promise((resolve) => setTimeout(resolve, 1500));
    expect(set).toEqual([]);
    expect(remembered).toEqual([]);
    screens.storageSettled("project", "instance-1");
    await eventually(async () => set.length, (count) => count >= 1, 5000);
    expect(renders).toBe(2);
    expect(remembered).toHaveLength(1);
    expect(remembered[0]).toContain("signed-in");
    screens.forget("project");
  });
});

describe("a branch whose shared storage keeps settling", () => {
  it("draws its parked Screens again at most once a gap, and still once more with the storage the last settle left", async () => {
    const rasters = { png: Buffer.alloc(1), w384: Buffer.alloc(1), w128: Buffer.alloc(1) };
    const parked = { typeName: "shape", type: "screen", id: "shape:parked", props: { instance: "instance-1", route: "/token", w: 1280, h: 800 } };
    const pictures = { has: async () => false, keyFor: async () => undefined, remember: async () => undefined, putPicture: async () => "f".repeat(40), remembered: async () => new Set(), forgetRemembered: async () => undefined, sweep: async () => undefined } as unknown as PictureStore;
    let version = 0;
    let renders = 0;
    const screens = new ScreenSnapshots({
      renderer: async () => {
        renders += 1;
        return rasters;
      },
      rasterizer: undefined,
      framer: undefined,
      pictures,
      read: async () => [parked] as unknown as TLRecord[],
      instance: async () => ({ id: "instance-1", state: "live", proxyPort: 1 }) as Instance,
      stateToken: async () => "token",
      storageVersion: () => `v${version}`,
      setPicture: async () => undefined,
      revision: async () => "revision-1",
      storageSettleGapMs: 4000,
    });
    screens.opened("project", [parked] as unknown as TLRecord[]);
    await eventually(async () => renders, (count) => count >= 1, 5000);
    version += 1;
    screens.storageSettled("project", "instance-1");
    await eventually(async () => renders, (count) => count >= 2, 5000);
    const settledAt = Date.now();
    for (let settle = 0; settle < 3; settle += 1) {
      version += 1;
      screens.storageSettled("project", "instance-1");
      await new Promise((resolve) => setTimeout(resolve, 600));
    }
    expect(renders).toBe(2);
    await eventually(async () => renders, (count) => count >= 3, 8000);
    expect(Date.now() - settledAt).toBeGreaterThanOrEqual(3500);
    await new Promise((resolve) => setTimeout(resolve, 1500));
    expect(renders).toBe(3);
    screens.forget("project");
  });
});

describe("a Screen with a page open on its own port when its branch's shared storage settles", () => {
  it("is not drawn again while the page stays open, and is drawn once the page closes, while the branch's parked Screens are drawn at once", { timeout: 120_000 }, async () => {
    const { engine, rpc, project, instance, screen } = await addRepository({ UNFRAMED_TEST_RENDERER: "ok" });
    const parked = { ...screen, id: "shape:parked", x: 2000, props: { ...screen.props, route: "/token" } };
    const shown = { ...screen, id: "shape:shown", x: 4000, props: { ...screen.props, route: "/token?shown" } };
    await put(rpc, project, [parked, shown]);
    await goLive(rpc, project, instance);
    await pictureOf(rpc, project, parked.id);
    const shownKey = await pictureOf(rpc, project, shown.id);
    const drawsOf = (id: string) => engine.stdout().split("\n").filter((line) => line.endsWith(`: captured a picture of ${id}`)).length;
    const { port } = await rpc.call("instances.screenPort", { project, instance: instance.id, shape: shown.id, holdsState: false });
    const at = { host: `127.0.0.1:${port}`, "sec-fetch-site": "same-origin" };
    const page = await new Promise<http.ClientRequest>((resolve, reject) => {
      const request = http.get({ host: "127.0.0.1", port, path: `${STORAGE_EVENTS_PATH}?client=shown-page`, headers: at }, (res) => {
        res.resume();
        resolve(request);
      });
      request.on("error", reject);
    });
    const [parkedBefore, shownBefore] = [drawsOf(parked.id), drawsOf(shown.id)];

    const body = JSON.stringify({ client: "shown-page", seq: 0, set: [["token", "shared-token"]], remove: [] });
    expect((await rawRequest(port, STORAGE_PATH, { method: "POST", body, headers: { ...at, origin: `http://127.0.0.1:${port}`, "content-type": "application/json" } })).status).toBe(204);
    await eventually(async () => drawsOf(parked.id), (count) => count > parkedBefore);
    await new Promise((resolve) => setTimeout(resolve, 2500));
    expect(drawsOf(shown.id)).toBe(shownBefore);
    expect((await screenOf(rpc, project, shown.id)).props.picture).toBe(shownKey);

    page.destroy();
    await eventually(async () => drawsOf(shown.id), (count) => count > shownBefore);
  });
});

describe.skipIf(chrome === undefined)("Screen pictures in headless Chrome", () => {
  it("captures a page as HTML with its parts resolved and three rasters of the right widths", { timeout: 120_000 }, async () => {
    const { engine, rpc, project, instance, screen } = await addRepository();
    await put(rpc, project, [{ ...screen, props: { ...screen.props, route: "/busy" } }]);
    await goLive(rpc, project, instance);
    const key = await pictureOf(rpc, project, screen.id);
    expect(await drawn(engine, project, key)).toEqual([200, 200, 200]);
    const dir = store(engine, project);
    expect(pngSize(await readFile(join(dir, `${key}.png`)))).toEqual({ width: 2560, height: 1600 });
    expect(pngSize(await readFile(join(dir, `${key}.w384.png`)))).toEqual({ width: 384, height: 240 });
    expect(pngSize(await readFile(join(dir, `${key}.w128.png`)))).toEqual({ width: 128, height: 80 });
    const html = await readFile(join(dir, `${key}.html`), "utf8");
    expect(key).toBe(hash(`1280x800\n${html}`));
    expect(html).not.toContain("uf-part:");
    expect(html).not.toContain("<script");
    expect(html).toContain("Busy app");
    const logo = `${hash(await (await fetch(`http://127.0.0.1:${(await rpc.call("instances.status", { project, id: instance.id })).proxyPort}/logo.png`)).arrayBuffer().then(Buffer.from))}.png`;
    expect(html).toContain(`parts/${logo}`);
    expect(await readdir(join(dir, "parts"))).toContain(logo);
  });

  it("draws each Screen with only its own cookies, never ones a picture of another Screen left in the headless browser", { timeout: 180_000 }, async () => {
    const { engine, rpc, project, instance, screen } = await addRepository();
    await put(rpc, project, [{ ...screen, props: { ...screen.props, route: "/whoami", state: "signed in", seed: { cookies: { session: "seeded" } } } }]);
    await goLive(rpc, project, instance);
    const seeded = await pictureOf(rpc, project, screen.id);
    expect(await readFile(join(store(engine, project), `${seeded}.html`), "utf8")).toContain("session=seeded");
    const plain = { ...screen, id: "shape:plain", x: 2000, props: { ...screen.props, route: "/whoami" } };
    await put(rpc, project, [plain]);
    const key = await pictureOf(rpc, project, plain.id);
    expect(await readFile(join(store(engine, project), `${key}.html`), "utf8")).not.toContain("session=seeded");
  });

  it("draws a Screen with no saved state signed in with its branch's shared localStorage and draws it again once a sign-out settles, keeps a Screen with a saved state on its own, and sends nothing a picture's page writes back to the branch", { timeout: 180_000 }, async () => {
    const { engine, rpc, project, instance, screen } = await addRepository();
    await put(rpc, project, [{ ...screen, props: { ...screen.props, route: "/token?login" } }]);
    await goLive(rpc, project, instance);
    await pictureOf(rpc, project, screen.id);
    const { port } = await rpc.call("instances.screenPort", { project, instance: instance.id, shape: screen.id, holdsState: false });
    const at = { host: `127.0.0.1:${port}`, "sec-fetch-site": "same-origin" };
    const bridge = async () => (await rawRequest(port, "/__unframed/bridge.js", { headers: at })).text;
    expect(await bridge()).not.toContain("signed-in-token");

    const body = JSON.stringify({ client: "canvas", seq: 0, set: [["token", "shared-token"]], remove: [] });
    expect((await rawRequest(port, STORAGE_PATH, { method: "POST", body, headers: { ...at, origin: `http://127.0.0.1:${port}`, "content-type": "application/json" } })).status).toBe(204);
    const parked = { ...screen, id: "shape:parked", x: 2000, props: { ...screen.props, route: "/token" } };
    const held = { ...screen, id: "shape:held", x: 4000, props: { ...screen.props, route: "/token", state: "signed out", seed: { local: { theme: "dark" } } } };
    await put(rpc, project, [parked, held]);
    const signedIn = await pictureOf(rpc, project, parked.id);
    expect(await readFile(join(store(engine, project), `${signedIn}.html`), "utf8")).toContain("shared-token");
    const heldKey = await pictureOf(rpc, project, held.id);
    const heldHtml = await readFile(join(store(engine, project), `${heldKey}.html`), "utf8");
    expect(heldHtml).toContain("signed out");
    expect(heldHtml).not.toContain("shared-token");
    expect(await bridge()).toContain('[["token","shared-token"]]');

    const signOut = JSON.stringify({ client: "canvas", seq: 1, set: [], remove: ["token"] });
    expect((await rawRequest(port, STORAGE_PATH, { method: "POST", body: signOut, headers: { ...at, origin: `http://127.0.0.1:${port}`, "content-type": "application/json" } })).status).toBe(204);
    const signedOut = await pictureOf(rpc, project, parked.id, signedIn);
    const parkedHtml = await readFile(join(store(engine, project), `${signedOut}.html`), "utf8");
    expect(parkedHtml).toContain("signed out");
    expect(parkedHtml).not.toContain("shared-token");
    expect((await screenOf(rpc, project, held.id)).props.picture).toBe(heldKey);
  });

  it("captures a new picture with a new key when a change in the worktree changes the page", { timeout: 120_000 }, async () => {
    const { rpc, project, instance, screen } = await addRepository();
    await put(rpc, project, [{ ...screen, props: { ...screen.props, route: "/page-text" } }]);
    const live = await goLive(rpc, project, instance);
    await writeFile(join(live.worktree, "page.txt"), "First");
    const first = await eventually(
      async () => (await screenOf(rpc, project, screen.id))?.props.picture as string | undefined,
      (picture) => picture !== undefined,
    );
    await writeFile(join(live.worktree, "page.txt"), "A much longer second text");
    const second = await pictureOf(rpc, project, screen.id, first);
    expect(second).toMatch(KEY);
    expect(second).not.toBe(first);
  });

  it("keeps what a WebGL canvas drew in the copy, not a black or empty buffer", { timeout: 120_000 }, async () => {
    const { engine, rpc, project, instance, screen } = await addRepository();
    await put(rpc, project, [{ ...screen, props: { ...screen.props, route: "/webgl", w: 400, h: 300 } }]);
    await goLive(rpc, project, instance);
    const key = await pictureOf(rpc, project, screen.id);
    const dir = store(engine, project);
    const html = await readFile(join(dir, `${key}.html`), "utf8");
    const part = /<img[^>]*src="parts\/([0-9a-f]{40}\.png)"/.exec(html)?.[1];
    expect(part).toBeDefined();
    const [r, g, b, a] = await pixelAt(await readFile(join(dir, "parts", part!)), 100, 50);
    expect({ r, b, a: a ?? 255 }).toEqual({ r: 0, b: 255, a: 255 });
    expect(Math.abs(g! - 128)).toBeLessThanOrEqual(1);
  });

  it("places a canvas's picture where the page's canvas rules put and round it, and shows a never-drawn canvas's own background instead of black", { timeout: 120_000 }, async () => {
    const { engine, rpc, project, instance, screen } = await addRepository();
    await put(rpc, project, [{ ...screen, props: { ...screen.props, route: "/webgl", w: 400, h: 300 } }]);
    await goLive(rpc, project, instance);
    const key = await pictureOf(rpc, project, screen.id);
    const html = await readFile(join(store(engine, project), `${key}.html`), "utf8");
    const pill = /<img[^>]*class="pill"[^>]*>/.exec(html)?.[0] ?? "";
    for (const attribute of ['data-uf-stand-in="canvas"', 'role="img"', 'aria-label="Glow"', 'data-kind="glow"', 'id="gl"']) expect(pill).toContain(attribute);
    const idle = /<img[^>]*class="idle"[^>]*>/.exec(html)?.[0] ?? "";
    expect(idle).toContain('data-uf-stand-in="canvas"');
    expect(idle).not.toContain("src=");
    expect(html).toContain(':is(canvas, img:where([data-uf-stand-in="canvas"])).pill');
    const { key: copy } = await rpc.call("screens.capture", { project, shape: screen.id, w: 400, h: 300, html: `${html}<!-- copy -->`, parts: [] });
    expect(await drawn(engine, project, copy!)).toEqual([200, 200, 200]);
    const png = await readFile(join(store(engine, project), `${copy}.png`));
    expect((await pixelAt(png, 4, 4)).slice(0, 3)).toEqual([255, 255, 255]);
    const [r, g, b] = await pixelAt(png, 200, 100);
    expect([r, b]).toEqual([0, 255]);
    expect(Math.abs(g! - 128)).toBeLessThanOrEqual(1);
    expect((await pixelAt(png, 100, 250)).slice(0, 3)).toEqual([255, 0, 0]);
  });

  it("pins each animation of the page in the copy: a paused one where it stands, a running loop at its most visible frame, an entrance at its end", { timeout: 120_000 }, async () => {
    const { engine, rpc, project, instance, screen } = await addRepository();
    await put(rpc, project, [{ ...screen, props: { ...screen.props, route: "/motion", w: 400, h: 300 } }]);
    await goLive(rpc, project, instance);
    const key = await pictureOf(rpc, project, screen.id);
    const html = await readFile(join(store(engine, project), `${key}.html`), "utf8");
    const styleOf = (id: string) => new RegExp(`<div id="${id}" style="([^"]*)"`).exec(html)?.[1] ?? "";
    const matrix = /transform:\s*matrix\(([^)]*)\)\s*!important/.exec(styleOf("spinner"))?.[1]?.split(",").map(Number) ?? [];
    expect(matrix.map((value) => Math.round(value * 1000) / 1000)).toEqual([0, 1, -1, 0, 0, 0]);
    expect(styleOf("pulse")).toMatch(/opacity:\s*1\s*!important/);
    expect(styleOf("entrance")).toMatch(/opacity:\s*0\.8\s*!important/);
  });

  it("renders each frame of a live copy as a stored part, at the frame's size and address", { timeout: 120_000 }, async () => {
    const { engine, rpc, project, screen } = await addRepository();
    const server = http.createServer((_request, response) => {
      response.writeHead(200, { "content-type": "text/html" });
      response.end('<!doctype html><html><body style="margin:0;background:rgb(0,0,255)"></body></html>');
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    try {
      const page = `http://127.0.0.1:${(server.address() as AddressInfo).port}/preview`;
      const html = '<!doctype html><html><head><style>body { margin: 0; background: rgb(0, 128, 0); }</style></head><body><img data-uf-stand-in="frame" src="uf-part:0" style="display:block;box-sizing:border-box;object-fit:fill;width:200px;height:100px"></body></html>';
      const { key } = await rpc.call("screens.capture", { project, shape: screen.id, w: 400, h: 300, html, parts: [{ url: framePartUrl({ url: page, w: 200, h: 100 }), type: FRAME_PART_TYPE, data: null }] });
      const dir = store(engine, project);
      const stored = await readFile(join(dir, `${key}.html`), "utf8");
      const part = /src="parts\/([0-9a-f]{40}\.png)"/.exec(stored)?.[1];
      expect(part).toBeDefined();
      expect(pngSize(await readFile(join(dir, "parts", part!)))).toEqual({ width: 400, height: 200 });
      expect(await drawn(engine, project, key!)).toEqual([200, 200, 200]);
      const png = await readFile(join(dir, `${key}.png`));
      expect((await pixelAt(png, 200, 100)).slice(0, 3)).toEqual([0, 0, 255]);
      expect((await pixelAt(png, 200, 400)).slice(0, 3)).toEqual([0, 128, 0]);
    } finally {
      server.close();
    }
  });

  it("rasterises a copy in the appearance the canvas reports, whatever the computer's own appearance", { timeout: 120_000 }, async () => {
    const { engine, rpc, project, screen } = await addRepository();
    await put(rpc, project, [{ ...screen, props: { ...screen.props, w: 390, h: 844 } }]);
    const page = (label: string) => `<!doctype html><html><head><style>body { margin: 0; background: rgb(255, 255, 255); } @media (prefers-color-scheme: dark) { body { background: rgb(0, 0, 0); } }</style></head><body><p>${label}</p></body></html>`;
    const background = async (label: string) => {
      const { key } = await rpc.call("screens.capture", { project, shape: screen.id, w: 390, h: 844, html: page(label), parts: [] });
      expect(await drawn(engine, project, key!)).toEqual([200, 200, 200]);
      return (await pixelAt(await readFile(join(store(engine, project), `${key}.png`)), 600, 1600)).slice(0, 3);
    };
    await rpc.call("preferences.set", { key: "screens.appearance", value: "dark" });
    expect(await background("dark")).toEqual([0, 0, 0]);
    await rpc.call("preferences.set", { key: "screens.appearance", value: "light" });
    expect(await background("light")).toEqual([255, 255, 255]);
  });

  it("keeps what a headless render's copy lost: a stylesheet from another origin and a canvas tainted by its image", { timeout: 120_000 }, async () => {
    const { rpc, project, instance, screen } = await addRepository();
    const server = http.createServer((request, response) => {
      if (request.url === "/theme.css") {
        response.writeHead(200, { "content-type": "text/css" });
        return void response.end("p { color: rgb(255, 0, 0); }");
      }
      response.writeHead(200, { "content-type": "image/png" });
      response.end(LOGO);
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    try {
      const other = `http://localhost:${(server.address() as AddressInfo).port}`;
      await put(rpc, project, [{ ...screen, props: { ...screen.props, route: `/lossy?assets=${encodeURIComponent(other)}`, w: 400, h: 300 } }]);
      await goLive(rpc, project, instance);
      const key = await pictureOf(rpc, project, screen.id);
      expect(await rpc.call("screens.pictureLost", { project, key })).toEqual({ lost: { sheets: [`${other}/theme.css`], canvases: 1, videos: 0, frames: 0 } });
    } finally {
      server.close();
    }
  });

  it("rasterises a live copy from screens.capture with its parts served from the store", { timeout: 120_000 }, async () => {
    const { engine, rpc, project, screen } = await addRepository();
    await put(rpc, project, [{ ...screen, props: { ...screen.props, w: 390, h: 844 } }]);
    const html = '<!doctype html><html><head><style>body { margin: 0; background: rgb(0, 128, 0); }</style></head><body><img src="uf-part:0" width="64" height="64"></body></html>';
    const { key } = await rpc.call("screens.capture", { project, shape: screen.id, w: 390, h: 844, html, parts: [{ url: "http://x/logo.png", type: "image/png", data: LOGO.toString("base64") }] });
    expect(key).toMatch(KEY);
    expect((await screenOf(rpc, project, screen.id)).props.picture).toBe(key);
    expect(await drawn(engine, project, key!)).toEqual([200, 200, 200]);
    const dir = store(engine, project);
    expect(pngSize(await readFile(join(dir, `${key}.png`)))).toEqual({ width: 780, height: 1688 });
    expect(pngSize(await readFile(join(dir, `${key}.w384.png`))).width).toBe(384);
    expect(pngSize(await readFile(join(dir, `${key}.w128.png`))).width).toBe(128);
  });
});
