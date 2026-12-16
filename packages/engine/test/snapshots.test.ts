import { existsSync } from "node:fs";
import { mkdir, readdir, readFile, utimes, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { decodePng } from "../src/screens/pngScale.ts";
import { until, scriptFolder, startAgentEngine, type AgentEngine } from "./agent.ts";
import { roomShape } from "./agentCanvas.ts";
import { pageShape } from "./canvasRecords.ts";
import { chromeOnMachine } from "./chrome.ts";
import { LEAVES_STATE, SEES_STATE, middleColour } from "./leftState.ts";

const pictured = (png: Buffer): any => {
  for (let at = 8; at < png.length; ) {
    const length = png.readUInt32BE(at);
    const type = png.subarray(at + 4, at + 8).toString("latin1");
    if (type === "tEXt") return JSON.parse(png.subarray(at + 8, at + 8 + length).toString("latin1").split("\0")[1]!);
    at += 12 + length;
  }
  return undefined;
};

const snapshotsDir = (agent: AgentEngine) => join(agent.folder, ".cache", "snapshots");
const snapshotFiles = async (agent: AgentEngine) => (await readdir(snapshotsDir(agent)).catch(() => [] as string[])).filter((name) => name.endsWith(".png")).sort();
const snapshot = async (agent: AgentEngine, name: string) => pictured(await readFile(join(snapshotsDir(agent), name)));

const seed = async (agent: AgentEngine, records: unknown[]) =>
  agent.rpc.call("testCanvas.apply", { project: "board", change: { put: records, remove: [] }, origin: { kind: "server", id: "test" } });

const update = async (agent: AgentEngine, id: string, props: Record<string, unknown>) => {
  const shape = await roomShape(agent, id);
  await seed(agent, [{ ...shape, props: { ...shape.props, ...props } }]);
};

const startSnapshotting = async (renderer: "ok" | "no-chrome" = "ok", script?: string) => {
  const agent = await startAgentEngine({ env: { UNFRAMED_TEST_RENDERER: renderer }, ...(script === undefined ? {} : { script }) });
  await writeFile(join(agent.folder, "1-landing.html"), "<h1>Landing</h1>");
  return agent;
};

describe("artifact snapshots", () => {
  it("renders a shape that has none, with its saved dials, into the cache folder, and the app's file route serves it", async () => {
    const agent = await startSnapshotting();
    const stream = agent.rpc.subscribe("artifact.snapshots", { project: "board" });
    await seed(agent, [pageShape("pg1", "100", { file: "1-landing.html", title: "Landing", dials: { accent: "#ff0000" } })]);
    const [name] = await until(async () => {
      const files = await snapshotFiles(agent);
      return files.length > 0 ? files : undefined;
    }, "the first snapshot");
    expect(name).toBe("1-landing.html-480x320-none-none.png");
    expect(await snapshot(agent, name!)).toMatchObject({
      url: `http://127.0.0.1:${agent.engine.previewPort}/p/board/1-landing.html`,
      file: "1-landing.html",
      w: 480,
      h: 320,
      dials: { accent: "#ff0000" },
    });
    await until(async () => stream.values.length === 1, "the stream to say so");
    expect(stream.values[0]).toEqual({ file: "1-landing.html", w: 480, h: 320, at: expect.any(Number), mode: null, kit: null });
    const served = await agent.engine.request("/api/file/board/1-landing.html?snapshot=480x320");
    expect(served.status).toBe(200);
    expect(served.headers["content-type"]).toBe("image/png");
    expect(pictured(served.body)).toMatchObject({ file: "1-landing.html" });
    expect((await readdir(agent.folder)).some((name) => name.includes("480x320"))).toBe(false);

    const later = agent.rpc.subscribe("artifact.snapshots", { project: "board" });
    await until(async () => later.values.length === 1, "the cached snapshot");
    expect(later.values[0]).toMatchObject({ file: "1-landing.html", w: 480, h: 320 });
  });

  it("renders again after a file replacement, a saved dial change and a resize over 10 %, and not for a smaller resize", async () => {
    const agent = await startSnapshotting();
    await writeFile(join(agent.folder, "2-landing.html"), "<h1>Landing v2</h1>");
    const stream = agent.rpc.subscribe("artifact.snapshots", { project: "board" });
    await seed(agent, [pageShape("pg1", "100", { file: "1-landing.html", title: "Landing" })]);
    await until(async () => stream.values.length === 1, "the first snapshot");

    await update(agent, "pg1", { file: "2-landing.html" });
    await until(async () => stream.values.length === 2, "the replaced file's snapshot");
    expect(stream.values[1]).toMatchObject({ file: "2-landing.html", w: 480, h: 320 });

    await update(agent, "pg1", { dials: { size: 30 } });
    await until(async () => stream.values.length === 3, "the tuned snapshot");
    expect(await snapshot(agent, "2-landing.html-480x320-none-none.png")).toMatchObject({ dials: { size: 30 } });

    await update(agent, "pg1", { w: 520 });
    await new Promise((resolve) => setTimeout(resolve, 1800));
    expect(stream.values).toHaveLength(3);
    await update(agent, "pg1", { w: 540 });
    await until(async () => stream.values.length === 4, "the resized snapshot");
    expect(stream.values[3]).toMatchObject({ file: "2-landing.html", w: 540, h: 320 });
    expect(await snapshotFiles(agent)).toEqual(["1-landing.html-480x320-none-none.png", "2-landing.html-480x320-none-none.png", "2-landing.html-540x320-none-none.png"]);
  });

  it("renders after an agent's write, with the file it wrote", async () => {
    const script = await scriptFolder({ write: { when: "^go", turns: [{ text: "Done.", tools: [{ name: "page_write", input: { shapeId: "pg1", html: "<!doctype html><h1>v2</h1>" } }] }] } });
    const agent = await startSnapshotting("ok", script);
    const stream = agent.rpc.subscribe("artifact.snapshots", { project: "board" });
    await seed(agent, [pageShape("pg1", "100", { file: "1-landing.html", title: "Landing" })]);
    await until(async () => stream.values.length === 1, "the first snapshot");
    const chatId = await agent.createChat();
    await agent.send(chatId, "go");
    await agent.settled(chatId, 1);
    const written = (await roomShape(agent, "pg1")).props.file as string;
    await until(async () => stream.values.some((item: any) => item.file === written), "the written file's snapshot");
  });

  it("waits for a shape's changes to settle, and renders one at a time", async () => {
    const agent = await startSnapshotting();
    await writeFile(join(agent.folder, "2-other.html"), "<h1>Other</h1>");
    const stream = agent.rpc.subscribe("artifact.snapshots", { project: "board" });
    await seed(agent, [pageShape("pg1", "100", { file: "1-landing.html" }), pageShape("pg2", "101", { file: "2-other.html" }, { y: 500 })]);
    await until(async () => stream.values.length === 2, "both first snapshots");
    const [first, second] = await Promise.all([snapshot(agent, "1-landing.html-480x320-none-none.png"), snapshot(agent, "2-other.html-480x320-none-none.png")]);
    const [earlier, later] = [first, second].sort((a, b) => a.startedAt - b.startedAt);
    expect(later.startedAt).toBeGreaterThanOrEqual(earlier.finishedAt);

    for (const size of [10, 20, 30]) {
      await update(agent, "pg1", { dials: { size } });
      await new Promise((resolve) => setTimeout(resolve, 150));
    }
    await until(async () => stream.values.length === 3, "the settled snapshot");
    await new Promise((resolve) => setTimeout(resolve, 1500));
    expect(stream.values).toHaveLength(3);
    expect(await snapshot(agent, "1-landing.html-480x320-none-none.png")).toMatchObject({ dials: { size: 30 } });
  });

  it("renders, on first opening a project, every artifact whose file has no snapshot that fits", async () => {
    const agent = await startSnapshotting();
    await writeFile(join(agent.folder, "2-other.html"), "<h1>Other</h1>");
    await agent.rpc.call("testCanvas.apply", {
      project: "board",
      change: { put: [pageShape("pg1", "100", { file: "1-landing.html" }), pageShape("pg2", "101", { file: "2-other.html" }, { y: 500 })], remove: [] },
      origin: { kind: "system", id: "import" },
    });
    await new Promise((resolve) => setTimeout(resolve, 1500));
    expect(await snapshotFiles(agent)).toEqual([]);
    await agent.engine.stop();
    const reopened = await startAgentEngine({ dataDir: agent.engine.dataDir, env: { UNFRAMED_TEST_RENDERER: "ok" } });
    await reopened.rpc.call("testCanvas.read", { project: "board" });
    await until(async () => (await snapshotFiles(reopened)).length === 2, "both snapshots after the open");
    expect(await snapshotFiles(reopened)).toEqual(["1-landing.html-480x320-none-none.png", "2-other.html-480x320-none-none.png"]);
  });

  it("renders again when the page's own file or a file it loads changes on disk, and not for an unrelated file", async () => {
    const agent = await startSnapshotting();
    await writeFile(join(agent.folder, "3-app.html"), `<!doctype html><link rel="stylesheet" href="./app.css"><script src="app.js?v=2"></script>`);
    await writeFile(join(agent.folder, "app.js"), "document.body.textContent = 'v1';");
    await writeFile(join(agent.folder, "app.css"), "body { color: red }");
    const stream = agent.rpc.subscribe("artifact.snapshots", { project: "board" });
    await seed(agent, [pageShape("pg1", "100", { file: "3-app.html" })]);
    await until(async () => stream.values.length === 1, "the first snapshot");

    await writeFile(join(agent.folder, "app.js"), "document.body.textContent = 'v2';");
    await until(async () => stream.values.length === 2, "the snapshot after the script changed");
    expect(stream.values[1]).toMatchObject({ file: "3-app.html", w: 480, h: 320 });
    expect((stream.values[1] as any).at).toBeGreaterThan((stream.values[0] as any).at);

    await writeFile(join(agent.folder, "app.css"), "body { color: blue }");
    await until(async () => stream.values.length === 3, "the snapshot after the stylesheet changed");

    await writeFile(join(agent.folder, "3-app.html"), `<!doctype html><h1>edited in place</h1>`);
    await until(async () => stream.values.length === 4, "the snapshot after the page itself changed");

    await writeFile(join(agent.folder, "unrelated.js"), "1");
    await new Promise((resolve) => setTimeout(resolve, 2000));
    expect(stream.values).toHaveLength(4);
  });

  it("tells the app when an artifact's file or a file it loads changes on disk, once per change, and not for an unrelated file", async () => {
    const agent = await startSnapshotting("no-chrome");
    await writeFile(join(agent.folder, "3-app.html"), `<!doctype html><script src="app.js"></script>`);
    await writeFile(join(agent.folder, "app.js"), "1");
    const changes = agent.rpc.subscribe("artifact.fileChanges", { project: "board" });
    await seed(agent, [pageShape("pg1", "100", { file: "3-app.html" }), pageShape("pg2", "101", { file: "1-landing.html" }, { y: 500 })]);
    await new Promise((resolve) => setTimeout(resolve, 500));
    await writeFile(join(agent.folder, "app.js"), "2");
    await until(async () => changes.values.length === 1, "the change to the script");
    expect(changes.values[0]).toEqual({ file: "3-app.html", stamp: expect.any(Number) });
    await writeFile(join(agent.folder, "1-landing.html"), "<h1>Edited</h1>");
    await until(async () => changes.values.length === 2, "the change to the other page");
    expect(changes.values[1]).toMatchObject({ file: "1-landing.html" });
    await writeFile(join(agent.folder, "unrelated.js"), "1");
    await writeFile(join(agent.folder, "nested.js"), "1");
    await new Promise((resolve) => setTimeout(resolve, 1500));
    expect(changes.values).toHaveLength(2);
  });

  it("announces a change once its writes go quiet, stamped by the engine, even when the file's time goes backwards or was in the future", async () => {
    const agent = await startSnapshotting();
    await writeFile(join(agent.folder, "3-app.html"), `<!doctype html><script src="app.js"></script>`);
    await writeFile(join(agent.folder, "app.js"), "start");
    const changes = agent.rpc.subscribe("artifact.fileChanges", { project: "board" });
    const stills = agent.rpc.subscribe("artifact.snapshots", { project: "board" });
    await seed(agent, [pageShape("pg1", "100", { file: "3-app.html" })]);
    await until(async () => stills.values.length === 1, "the first snapshot");

    for (let chunk = 1; chunk <= 5; chunk++) {
      await writeFile(join(agent.folder, "app.js"), "x".repeat(chunk * 1000));
      await new Promise((resolve) => setTimeout(resolve, 300));
    }
    await until(async () => changes.values.length === 1, "one change after the writes went quiet");
    await new Promise((resolve) => setTimeout(resolve, 1500));
    expect(changes.values).toHaveLength(1);

    const past = new Date(Date.now() - 86_400_000);
    await writeFile(join(agent.folder, "app.js"), "restored from a backup");
    await utimes(join(agent.folder, "app.js"), past, past);
    await until(async () => changes.values.length === 2, "the change to an older time");
    const stamps = changes.values.map((change: any) => change.stamp);
    expect(stamps[1]).toBeGreaterThan(stamps[0]);
    await until(async () => stills.values.length >= 3, "a snapshot after the older-time change");

    const future = new Date(Date.now() + 86_400_000);
    await writeFile(join(agent.folder, "app.js"), "dated tomorrow");
    await utimes(join(agent.folder, "app.js"), future, future);
    await until(async () => changes.values.length === 3, "the change to a future time");
    await writeFile(join(agent.folder, "app.js"), "edited today");
    await until(async () => changes.values.length === 4, "the next edit, older than the future time");
  });

  it("renders again on opening a project when a file changed to an older time while it was closed", async () => {
    const agent = await startSnapshotting();
    await writeFile(join(agent.folder, "3-app.html"), `<!doctype html><script src="app.js"></script>`);
    await writeFile(join(agent.folder, "app.js"), "one");
    await seed(agent, [pageShape("pg1", "100", { file: "3-app.html" })]);
    await until(async () => (await snapshotFiles(agent)).includes("3-app.html-480x320-none-none.png"), "the first snapshot");
    const first = await snapshot(agent, "3-app.html-480x320-none-none.png");
    await agent.engine.stop();
    const past = new Date(Date.now() - 86_400_000);
    await writeFile(join(agent.folder, "app.js"), "two, restored with an old time");
    await utimes(join(agent.folder, "app.js"), past, past);
    const reopened = await startAgentEngine({ dataDir: agent.engine.dataDir, env: { UNFRAMED_TEST_RENDERER: "ok" } });
    await reopened.rpc.call("testCanvas.read", { project: "board" });
    await until(async () => (await snapshot(reopened, "3-app.html-480x320-none-none.png")).startedAt > first.startedAt, "a fresh snapshot after the open");
  });

  it("starts no file watch that outlives a project opened and closed in the same moment", async () => {
    const agent = await startSnapshotting("no-chrome");
    await agent.rpc.call("projects.create", { name: "brief" });
    await Promise.all([agent.rpc.call("testCanvas.read", { project: "brief" }), agent.rpc.call("projects.rename", { name: "brief", to: "brief-two" }).catch(() => undefined)]);
    await new Promise((resolve) => setTimeout(resolve, 1500));
    const out = agent.engine.stdout();
    const started = out.split("\n").filter((line) => line.includes("brief: following artifact files")).length;
    const stopped = out.split("\n").filter((line) => line.includes("brief: stopped following artifact files")).length;
    expect(started).toBe(stopped);
  });

  it("does not count the engine's own support files, which reach live frames by message, as changes", async () => {
    const agent = await startSnapshotting("no-chrome");
    await writeFile(join(agent.folder, "3-app.html"), `<!doctype html><script src="unframed-dials.js"></script><script src="unframed-tokens.js"></script><script src="unframed-edit.js"></script><script src="gsap.js"></script><script src="card.component.js"></script>`);
    const changes = agent.rpc.subscribe("artifact.fileChanges", { project: "board" });
    await seed(agent, [pageShape("pg1", "100", { file: "3-app.html" })]);
    await new Promise((resolve) => setTimeout(resolve, 500));
    for (const name of ["unframed-dials.js", "unframed-tokens.js", "unframed-edit.js", "gsap.js", "card.component.js"]) await writeFile(join(agent.folder, name), `/* ${Date.now()} */`);
    await new Promise((resolve) => setTimeout(resolve, 1500));
    expect(changes.values).toEqual([]);
  });

  it("stops following a project's files once it closes, and follows them in the project's new folder after the output folder changes", async () => {
    const agent = await startSnapshotting();
    await writeFile(join(agent.folder, "3-app.html"), `<!doctype html><script src="app.js"></script>`);
    await writeFile(join(agent.folder, "app.js"), "1");
    await seed(agent, [pageShape("pg1", "100", { file: "3-app.html" })]);
    await until(async () => (await snapshotFiles(agent)).length === 1, "the first snapshot");

    const moved = join(agent.engine.dataDir, "elsewhere");
    await mkdir(join(moved, "board"), { recursive: true });
    await writeFile(join(moved, "board", "3-app.html"), `<!doctype html><script src="app.js"></script>`);
    await writeFile(join(moved, "board", "app.js"), "1");
    await agent.rpc.call("settings.update", { outputDir: moved });
    const stream = agent.rpc.subscribe("artifact.snapshots", { project: "board" });
    await agent.rpc.call("testCanvas.read", { project: "board" });
    await seed(agent, [pageShape("pg1", "100", { file: "3-app.html" })]);
    await until(async () => stream.values.length === 1, "the first snapshot in the new folder");

    await writeFile(join(agent.folder, "app.js"), "2");
    await new Promise((resolve) => setTimeout(resolve, 2000));
    expect(stream.values).toHaveLength(1);

    await writeFile(join(moved, "board", "app.js"), "2");
    await until(async () => stream.values.length === 2, "the snapshot after the script changed in the new folder");
  });

  it("renders again, on opening a project, a snapshot older than its page or a file the page loads", async () => {
    const agent = await startSnapshotting();
    await writeFile(join(agent.folder, "3-app.html"), `<!doctype html><script src="./app.js"></script>`);
    await writeFile(join(agent.folder, "app.js"), "document.body.textContent = 'v1';");
    const stream = agent.rpc.subscribe("artifact.snapshots", { project: "board" });
    await seed(agent, [pageShape("pg1", "100", { file: "3-app.html" })]);
    await until(async () => stream.values.length === 1, "the first snapshot");
    const first = await snapshot(agent, "3-app.html-480x320-none-none.png");
    await agent.engine.stop();
    await new Promise((resolve) => setTimeout(resolve, 50));
    await writeFile(join(agent.folder, "app.js"), "document.body.textContent = 'v2';");
    const reopened = await startAgentEngine({ dataDir: agent.engine.dataDir, env: { UNFRAMED_TEST_RENDERER: "ok" } });
    await reopened.rpc.call("testCanvas.read", { project: "board" });
    await until(async () => (await snapshot(reopened, "3-app.html-480x320-none-none.png")).startedAt > first.startedAt, "a fresh snapshot after the open");
  });

  it("renders a scaled artifact at its layout size, and not again when only its scale changes", async () => {
    const agent = await startSnapshotting();
    const stream = agent.rpc.subscribe("artifact.snapshots", { project: "board" });
    await seed(agent, [pageShape("pg1", "100", { file: "1-landing.html", w: 720, h: 450, scale: 0.5 })]);
    await until(async () => stream.values.length === 1, "the first snapshot");
    expect(stream.values[0]).toMatchObject({ file: "1-landing.html", w: 1440, h: 900 });
    expect(await snapshot(agent, "1-landing.html-1440x900-none-none.png")).toMatchObject({ w: 1440, h: 900 });

    await update(agent, "pg1", { w: 360, h: 225, scale: 0.25 });
    await new Promise((resolve) => setTimeout(resolve, 1800));
    expect(stream.values).toHaveLength(1);
  });

  it("makes no snapshot on a machine with no Chromium", async () => {
    const agent = await startSnapshotting("no-chrome");
    const stream = agent.rpc.subscribe("artifact.snapshots", { project: "board" });
    await seed(agent, [pageShape("pg1", "100", { file: "1-landing.html" })]);
    await update(agent, "pg1", { dials: { size: 3 } });
    await new Promise((resolve) => setTimeout(resolve, 2000));
    expect(stream.values).toEqual([]);
    expect(existsSync(snapshotsDir(agent))).toBe(false);
  });
});

describe.skipIf(chromeOnMachine === undefined)("artifact snapshots in headless Chrome", () => {
  it("draw a page at its shape's size, twice as dense", { timeout: 120_000 }, async () => {
    const agent = await startAgentEngine();
    try {
      await writeFile(join(agent.folder, "1-green.html"), `<!doctype html><html><body style="margin:0;background:#0f0"></body></html>`);
      await seed(agent, [pageShape("pg1", "100", { file: "1-green.html", title: "Green" })]);
      const [name] = await until(async () => {
        const files = await snapshotFiles(agent);
        return files.length > 0 ? files : undefined;
      }, "the snapshot", 60_000);
      const pixels = await decodePng(await readFile(join(snapshotsDir(agent), name!)));
      expect([pixels.width, pixels.height]).toEqual([960, 640]);
    } finally {
      await agent.engine.dispose();
    }
  });

  it("draws each page with none of the cookies or storage an earlier snapshot's page left in the headless browser", { timeout: 120_000 }, async () => {
    const agent = await startAgentEngine();
    try {
      await writeFile(join(agent.folder, "1-leaves.html"), LEAVES_STATE);
      await writeFile(join(agent.folder, "2-sees.html"), SEES_STATE);
      const stream = agent.rpc.subscribe("artifact.snapshots", { project: "board" });
      await seed(agent, [pageShape("pg1", "100", { file: "1-leaves.html", title: "Leaves" })]);
      await until(async () => stream.values.length === 1, "the first page's snapshot", 60_000);
      await seed(agent, [pageShape("pg2", "101", { file: "2-sees.html", title: "Sees" }, { x: 600 })]);
      await until(async () => stream.values.length === 2, "the second page's snapshot", 60_000);
      expect(middleColour(await decodePng(await readFile(join(snapshotsDir(agent), "2-sees.html-480x320-none-none.png"))))).toBe("green");
    } finally {
      await agent.engine.dispose();
    }
  });
});
