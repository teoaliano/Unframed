import { readFile, readdir } from "node:fs/promises";
import { join } from "node:path";
import type { Page } from "@playwright/test";
import { repoRoot } from "../../engine/test/engineProcess.ts";
import type { TestEngine } from "../../engine/test/engineProcess.ts";
import { openCanvas, roomRecords, shapeOnScreen } from "./canvas.ts";
import { createChat, expect, test } from "./agent.ts";
import { dialsPage, filledArtifact, insideFrame, writeBridge } from "./artifacts.ts";
import { clickShape } from "./generation.ts";

const installNative = async (page: Page, bridge: number | undefined = 1) => {
  await page.addInitScript((version) => {
    const sent: unknown[] = [];
    (window as unknown as { __panelSent: unknown[] }).__panelSent = sent;
    if (version !== null) (window as unknown as { unframedNative: unknown }).unframedNative = { app: "unframed-native", bridge: version };
    (window as unknown as { webkit: unknown }).webkit = { messageHandlers: { unframedPanel: { postMessage: (message: unknown) => sent.push(JSON.parse(JSON.stringify(message))) } } };
  }, bridge ?? null);
};

type Sent = { type: string; [key: string]: unknown };

const sent = (page: Page): Promise<Sent[]> => page.evaluate(() => (window as unknown as { __panelSent: Sent[] }).__panelSent);

const lastOf = async (page: Page, type: string): Promise<Sent | undefined> => (await sent(page)).filter((message) => message.type === type).at(-1);

const receive = (page: Page, message: unknown) => page.evaluate((value) => (window as unknown as { unframedPanel?: { receive(value: unknown): boolean } }).unframedPanel?.receive(value), message);

const parametersToggle = (page: Page) => page.getByTestId("selection-toolbar").getByRole("button", { name: "Parameters" });
const generateButton = (page: Page) => page.getByTestId("selection-toolbar").getByRole("button", { name: /^Generate/ });
const webPanel = (page: Page) => page.getByTestId("artifact-parameters-panel");

const onBoard = async (page: Page, engine: TestEngine) => {
  await openCanvas(page, engine);
  await writeBridge(engine);
  await filledArtifact(engine, { id: "shape:tuned", kind: "page", ref: "150", at: { x: -520, y: -40 }, size: { w: 300, h: 200 }, title: "Tuned", html: dialsPage({ size: [12, 8, 40] }) });
  await expect(shapeOnScreen(page, "shape:tuned")).toBeVisible();
};

test("with the marker, Parameters opens the native panel instead of the web one, and its dials save live", async ({ page, agent }) => {
  await installNative(page);
  await onBoard(page, agent);
  await clickShape(page, "shape:tuned");
  await parametersToggle(page).click();
  await expect.poll(async () => (await lastOf(page, "parameters"))?.values).toEqual({ size: 12 });
  await expect(webPanel(page)).toHaveCount(0);
  await expect(parametersToggle(page)).toHaveAttribute("aria-pressed", "true");
  const shown = (await lastOf(page, "parameters"))!;
  expect(shown).toMatchObject({ shapeId: "shape:tuned", title: "Tuned", name: "Look", changed: false, canApply: true, agent: { state: "idle" } });
  expect(shown.schema).toMatchObject({ size: { kind: "range", min: 8, max: 40 } });

  expect(await receive(page, { type: "dials.set", shapeId: "shape:tuned", values: { size: 30 } })).toBe(true);
  await expect(insideFrame(page, "shape:tuned").locator("#values")).toHaveText('{"size":30}');
  await expect.poll(async () => ((await roomRecords(agent, "default")).find((record) => record.id === "shape:tuned") as { props: { dials?: unknown } }).props.dials).toEqual({ size: 30 });
  await expect.poll(async () => (await lastOf(page, "parameters"))?.changed).toBe(true);

  await receive(page, { type: "dials.reset", shapeId: "shape:tuned" });
  await expect(insideFrame(page, "shape:tuned").locator("#values")).toHaveText('{"size":12}');
});

test("the native panel closes with its toolbar button, with ✕ in the panel, and on a tap on empty canvas", async ({ page, agent }) => {
  await installNative(page);
  await onBoard(page, agent);
  await clickShape(page, "shape:tuned");
  await parametersToggle(page).click();
  await expect.poll(() => lastOf(page, "parameters")).toBeDefined();
  await parametersToggle(page).click();
  await expect.poll(async () => (await sent(page)).at(-1)).toEqual({ type: "close", panel: "parameters" });
  await expect(parametersToggle(page)).toHaveAttribute("aria-pressed", "false");

  await parametersToggle(page).click();
  await expect.poll(async () => (await sent(page)).at(-1)?.type).toBe("parameters");
  await receive(page, { type: "closed", panel: "parameters" });
  await expect(parametersToggle(page)).toHaveAttribute("aria-pressed", "false");

  await parametersToggle(page).click();
  await expect.poll(async () => (await sent(page)).at(-1)?.type).toBe("parameters");
  await page.keyboard.press("Escape");
  await page.mouse.click(40, 400);
  await expect.poll(async () => (await sent(page)).at(-1)).toEqual({ type: "close", panel: "parameters" });
});

test("without the marker, or with a bridge version the canvas does not know, the web Parameters panel shows", async ({ page, agent }) => {
  await installNative(page, 99);
  await onBoard(page, agent);
  await clickShape(page, "shape:tuned");
  await parametersToggle(page).click();
  await expect(webPanel(page)).toBeVisible();
  expect(await lastOf(page, "parameters")).toBeUndefined();
});

test("with the marker, Generate opens the native tray, takes edits from it and closes from it", async ({ page, agent }) => {
  await installNative(page);
  await onBoard(page, agent);
  await clickShape(page, "shape:sample-subject");
  await generateButton(page).click();
  await expect.poll(async () => (await lastOf(page, "generate")) !== undefined).toBe(true);
  await expect(page.getByTestId("composer")).toBeHidden();
  await expect(generateButton(page)).toHaveAttribute("aria-pressed", "true");
  const tray = (await lastOf(page, "generate"))!.tray as { medium: string; media: Array<{ id: string }>; placeholder: string };
  expect(tray.media.map((each) => each.id)).toContain("image");
  expect(tray.placeholder).toBe("What should this make?");

  await receive(page, { type: "generate.instruction", text: "make it blue" });
  await expect.poll(async () => ((await lastOf(page, "generate"))!.tray as { instruction: string }).instruction).toBe("make it blue");
  await receive(page, { type: "generate.medium", medium: "video" });
  await expect.poll(async () => ((await lastOf(page, "generate"))!.tray as { medium: string }).medium).toBe("video");

  await receive(page, { type: "closed", panel: "generate" });
  await expect(generateButton(page)).not.toHaveAttribute("aria-pressed", "true");
  await expect.poll(async () => (await sent(page)).at(-1)).toEqual({ type: "close", panel: "generate" });
});

test("Generate follows the selection and closes when nothing is selected", async ({ page, agent }) => {
  await installNative(page);
  await onBoard(page, agent);
  await clickShape(page, "shape:sample-subject");
  await generateButton(page).click();
  await expect.poll(async () => (await lastOf(page, "generate")) !== undefined).toBe(true);
  await clickShape(page, "shape:sample-scene");
  await expect.poll(async () => ((await lastOf(page, "generate"))!.tray as { sources: string }).sources).toMatch(/\S/);
  await page.keyboard.press("Escape");
  await page.mouse.click(40, 400);
  await expect.poll(async () => (await sent(page)).at(-1)).toEqual({ type: "close", panel: "generate" });
});

test("the canvas accepts every panel message in the shared examples the Swift tests read", async ({ page, agent }) => {
  await installNative(page);
  await onBoard(page, agent);
  await clickShape(page, "shape:tuned");
  await parametersToggle(page).click();
  await expect.poll(() => lastOf(page, "parameters")).toBeDefined();
  const folder = join(repoRoot, "apps", "ios", "Examples");
  for (const name of (await readdir(folder)).filter((each) => each.startsWith("panel-"))) {
    const example = JSON.parse(await readFile(join(folder, name), "utf8"));
    expect(await receive(page, example), name).toBe(true);
  }
  expect(await receive(page, { type: "dials.set", shapeId: 3 })).toBe(false);
});

test("injected with the machine's address and a device key, the page sends the key as a socket subprotocol", async ({ page, agent }) => {
  const key = "a".repeat(64);
  await page.addInitScript((value) => {
    const opened: Array<{ url: string; protocols: unknown }> = [];
    (window as unknown as { __opened: unknown }).__opened = opened;
    const Real = window.WebSocket;
    window.WebSocket = function (url: string | URL, protocols?: string | string[]) {
      opened.push({ url: String(url), protocols });
      return new Real(url, protocols);
    } as unknown as typeof WebSocket;
    Object.assign(window, { unframedEngineOrigin: "https://studio.tail1.ts.net", unframedDeviceKey: value });
  }, key);
  await page.goto(`http://localhost:${agent.port}/`);
  await expect.poll(() => page.evaluate(() => (window as unknown as { __opened: Array<{ url: string; protocols: unknown }> }).__opened[0])).toEqual({
    url: "wss://studio.tail1.ts.net/ws",
    protocols: [`unframed-key.${key}`],
  });
});

test("Parameters follows the selection to another page and closes on anything else", async ({ page, agent }) => {
  await installNative(page);
  await onBoard(page, agent);
  await filledArtifact(agent, { id: "shape:other", kind: "page", ref: "151", at: { x: 120, y: -40 }, size: { w: 300, h: 200 }, title: "Other", html: dialsPage({ size: [20, 8, 40] }) });
  await expect(shapeOnScreen(page, "shape:other")).toBeVisible();
  await clickShape(page, "shape:tuned");
  await parametersToggle(page).click();
  await expect.poll(async () => (await lastOf(page, "parameters"))?.shapeId).toBe("shape:tuned");
  await clickShape(page, "shape:other");
  await expect.poll(async () => (await lastOf(page, "parameters"))?.shapeId).toBe("shape:other");
  await clickShape(page, "shape:sample-subject");
  await expect.poll(async () => (await sent(page)).at(-1)).toEqual({ type: "close", panel: "parameters" });
});

test("Open chat opens the agent chat, and that closes the native panel", async ({ page, agent }) => {
  await installNative(page);
  await onBoard(page, agent);
  await clickShape(page, "shape:tuned");
  await parametersToggle(page).click();
  await expect.poll(() => lastOf(page, "parameters")).toBeDefined();
  const [chat] = await Promise.all([createChat(agent, { title: "Tuning", tags: ["shape:tuned"] })]);
  await receive(page, { type: "agent.openChat", chatId: chat });
  await expect(page.locator("aside[data-view='chat']").getByRole("heading", { name: "Tuning" })).toBeVisible();
  await expect.poll(async () => (await sent(page)).at(-1)).toEqual({ type: "close", panel: "parameters" });
});
