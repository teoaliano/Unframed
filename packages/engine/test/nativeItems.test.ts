import { randomUUID } from "node:crypto";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { TLRecord } from "@tldraw/tlschema";
import { applyParametersInstruction } from "@unframed/domain";
import { describe, expect, it } from "vitest";
import { imageAsset, imageShape, pageShape, promptShape } from "./canvasRecords.ts";
import type { TestEngine } from "./harness.ts";
import { appPortOf, nativeRequest, nativeRpc, pairNative, startNativeEngine } from "./nativeClient.ts";

const PROJECT = "board";
const PNG = Buffer.from("89504e470d0a1a0a0000000d49484452", "hex");

const seed = async (engine: TestEngine, records: TLRecord[]) => {
  await (await engine.rpc()).call("testCanvas.apply", { project: PROJECT, change: { put: records, remove: [] }, origin: { kind: "server", id: "test" } });
};

const startBoard = async (env: Record<string, string> = {}) => {
  const { engine } = await startNativeEngine({ env: { UNFRAMED_TEST_CANVAS: "1", ...env } });
  await (await engine.rpc()).call("projects.create", { name: PROJECT });
  const folder = join(engine.dataDir, "output", PROJECT);
  await mkdir(folder, { recursive: true });
  await writeFile(join(folder, "fox.png"), PNG);
  const port = await appPortOf(engine);
  const device = await pairNative(engine, port);
  return { engine, port, device };
};

describe("native.items", () => {
  it("sends every image, text result, page and motion, newest first, with saved dials", async () => {
    const { engine, port, device } = await startBoard();
    await seed(engine, [imageAsset("fox", "project-file:fox.png"), imageShape("fox", "1", "asset:fox")]);
    await seed(engine, [promptShape("note", "2", "Just a prompt")]);
    await seed(engine, [promptShape("answer", "3", "A haiku\nabout foxes", {}, { unframed: { result: { medium: "text" } } })]);
    await seed(engine, [pageShape("card", "4", { file: "card.html", title: "Card", dials: { hue: 120 } })]);
    const rpc = await nativeRpc(port, device.key);
    const stream = rpc.subscribe("native.items", { project: PROJECT });
    const first = await stream.next();
    expect(first.items.map((item) => [item.id, item.kind, item.title])).toEqual([
      ["shape:card", "page", "Card"],
      ["shape:answer", "text", "A haiku"],
      ["shape:fox", "image", "fox.png"],
    ]);
    expect(first.items[0]).toMatchObject({ dials: { hue: 120 }, chats: [] });
    expect(first.items[1]).toMatchObject({ text: "A haiku\nabout foxes", url: null });
    expect(first.items.every((item) => item.createdAt !== null)).toBe(true);
    await stream.close();
  });

  it("sends the list again when the project changes", async () => {
    const { engine, port, device } = await startBoard();
    const rpc = await nativeRpc(port, device.key);
    const stream = rpc.subscribe("native.items", { project: PROJECT });
    expect((await stream.next()).items).toEqual([]);
    await seed(engine, [imageAsset("fox", "project-file:fox.png"), imageShape("fox", "1", "asset:fox")]);
    expect((await stream.next()).items.map((item) => item.id)).toEqual(["shape:fox"]);
    await stream.close();
  });

  it("hands a page a signed link to its latest still once the engine renders one", async () => {
    const { engine, port, device } = await startBoard({ UNFRAMED_TEST_RENDERER: "ok" });
    await writeFile(join(engine.dataDir, "output", PROJECT, "card.html"), "<p>Card</p>");
    await seed(engine, [imageAsset("fox", "project-file:fox.png"), imageShape("fox", "1", "asset:fox")]);
    await seed(engine, [pageShape("card", "4", { file: "card.html", title: "Card" })]);
    const stream = (await nativeRpc(port, device.key)).subscribe("native.items", { project: PROJECT });
    let items = (await stream.next()).items;
    while (items[0]!.still === null) items = (await stream.next()).items;
    expect(items.find((item) => item.kind === "image")!.still).toBeNull();
    const still = items[0]!.still!;
    expect(still).toMatch(/^\/api\/file\/board\/card\.html\?t=[^&]+&snapshot=480x320&mode=none&kit=none&v=\d+$/);
    const served = await nativeRequest(port, still);
    expect(served.status).toBe(200);
    expect(served.body.subarray(1, 4).toString("latin1")).toBe("PNG");
    await stream.close();
  });

  it("lists the conversations tagged with an item", async () => {
    const { engine, port, device } = await startBoard();
    await seed(engine, [pageShape("card", "4", { file: "card.html", title: "Card" })]);
    const rpc = await nativeRpc(port, device.key);
    const stream = rpc.subscribe("native.items", { project: PROJECT });
    expect((await stream.next()).items[0]!.chats).toEqual([]);
    await rpc.call("orchestration.dispatchCommand", {
      type: "thread.create",
      commandId: randomUUID(),
      projectId: PROJECT,
      threadId: "chat-card",
      modelSelection: { provider: "claude", model: "", traits: {} },
      tags: ["shape:card"],
      createdAt: new Date().toISOString(),
    } as never);
    expect((await stream.next()).items[0]!.chats).toEqual(["chat-card"]);
    await stream.close();
  });
});

describe("signed file URLs", () => {
  const imageUrl = async (port: number, key: string, engine: TestEngine): Promise<string> => {
    await seed(engine, [imageAsset("fox", "project-file:fox.png"), imageShape("fox", "1", "asset:fox")]);
    const rpc = await nativeRpc(port, key);
    const stream = rpc.subscribe("native.items", { project: PROJECT });
    const url = (await stream.next()).items[0]!.url!;
    await stream.close();
    return url;
  };

  it("serves a file to a device with a valid token and no key", async () => {
    const { engine, port, device } = await startBoard();
    const url = await imageUrl(port, device.key, engine);
    expect(url).toMatch(/^\/api\/file\/board\/fox\.png\?t=/);
    const answer = await nativeRequest(port, url);
    expect(answer.status).toBe(200);
    expect(answer.body.equals(PNG)).toBe(true);
  });

  it("refuses a token used for another path, a changed token and one from a removed device", async () => {
    const { engine, port, device } = await startBoard();
    const url = await imageUrl(port, device.key, engine);
    const token = new URL(url, "https://x").searchParams.get("t")!;
    expect((await nativeRequest(port, `/api/file/board/other.png?t=${encodeURIComponent(token)}`)).status).toBe(401);
    expect((await nativeRequest(port, `/api/file/board/fox.png?t=${encodeURIComponent(`${token}x`)}`)).status).toBe(401);
    await (await engine.rpc()).call("native.revoke", { id: device.deviceId });
    expect((await nativeRequest(port, url)).status).toBe(401);
  });

  it("refuses an expired token", async () => {
    const { engine, port, device } = await startBoard({ UNFRAMED_TEST_SIGNED_URL_TTL_MS: "300" });
    const url = await imageUrl(port, device.key, engine);
    await new Promise((done) => setTimeout(done, 400));
    expect((await nativeRequest(port, url)).status).toBe(401);
  });

  it("sends the list again with fresh links before they expire", async () => {
    const { engine, port, device } = await startBoard({ UNFRAMED_TEST_SIGNED_URL_TTL_MS: "2000" });
    await seed(engine, [imageAsset("fox", "project-file:fox.png"), imageShape("fox", "1", "asset:fox")]);
    const stream = (await nativeRpc(port, device.key)).subscribe("native.items", { project: PROJECT });
    const first = (await stream.next()).items[0]!.url!;
    const again = (await stream.next()).items[0]!.url!;
    expect(again).not.toBe(first);
    await new Promise((done) => setTimeout(done, 1200));
    expect((await nativeRequest(port, again)).status).toBe(200);
    await stream.close();
  });

  it("hands the Mac plain loopback URLs", async () => {
    const { engine } = await startBoard();
    await seed(engine, [imageAsset("fox", "project-file:fox.png"), imageShape("fox", "1", "asset:fox")]);
    const stream = (await engine.rpc()).subscribe("native.items", { project: PROJECT });
    expect((await stream.next()).items[0]!.url).toBe("/api/file/board/fox.png");
    await stream.close();
  });
});

describe("native.setDials", () => {
  it("saves dial values on the page, so the board and the item list see them", async () => {
    const { engine, port, device } = await startBoard();
    await seed(engine, [pageShape("card", "4", { file: "card.html", title: "Card" })]);
    const rpc = await nativeRpc(port, device.key);
    const stream = rpc.subscribe("native.items", { project: PROJECT });
    expect((await stream.next()).items[0]!.dials).toBeNull();
    await rpc.call("native.setDials", { project: PROJECT, shapeId: "shape:card", values: { hue: 40, label: "Hi" } });
    expect((await stream.next()).items[0]!.dials).toEqual({ hue: 40, label: "Hi" });
    const read = await (await engine.rpc()).call("testCanvas.read", { project: PROJECT });
    const card = read.records.find((record) => (record as { id: string }).id === "shape:card") as { props: { dials: unknown } };
    expect(card.props.dials).toEqual({ hue: 40, label: "Hi" });
    await stream.close();
  });

  it("hands the phone the desktop's Apply instruction for a page's saved dials", async () => {
    const { engine, port, device } = await startBoard();
    await seed(engine, [pageShape("card", "4", { file: "card.html", title: "Card", dials: { hue: 200, layout: { dense: true } } })]);
    const rpc = await nativeRpc(port, device.key);
    const { text } = await rpc.call("native.applyDialsText", { project: PROJECT, shapeId: "shape:card", name: "Look" });
    expect(text).toBe(applyParametersInstruction({ name: "Look", kind: "page", title: "Card", values: { hue: 200, layout: { dense: true } } }));
    await seed(engine, [imageAsset("fox", "project-file:fox.png"), imageShape("fox", "1", "asset:fox")]);
    await expect(rpc.call("native.applyDialsText", { project: PROJECT, shapeId: "shape:fox", name: "Look" })).rejects.toMatchObject({ code: "not_found" });
  });

  it("refuses a shape that is not a page or motion", async () => {
    const { engine, port, device } = await startBoard();
    await seed(engine, [imageAsset("fox", "project-file:fox.png"), imageShape("fox", "1", "asset:fox")]);
    const rpc = await nativeRpc(port, device.key);
    await expect(rpc.call("native.setDials", { project: PROJECT, shapeId: "shape:fox", values: {} })).rejects.toMatchObject({ code: "not_found" });
  });
});
