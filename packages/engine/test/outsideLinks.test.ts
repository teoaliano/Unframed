import { existsSync, readdirSync } from "node:fs";
import { homedir } from "node:os";
import { chromeCandidates, designLink } from "@unframed/domain";
import { describe, expect, it } from "vitest";
import { linkReadTool } from "../src/agent/linkTool.ts";
import type { McpTool, ToolAnswer } from "../src/agent/mcp.ts";
import { PROJECT, startAgentEngine } from "./agent.ts";
import { outsideLink } from "./outsideCalls.ts";

const prompt = (id: string, text: string) => ({ type: "create", id, kind: "prompt", x: 0, y: 0, props: { text } });

const NO_WINDOW = "Unframed has no window open on this project, so there is nothing to look at. Ask the person to open the project in Unframed.";

/** A page link's picture comes from a headless Chrome preview when this machine has one, else from the open window. */
const chrome = chromeCandidates({
  platform: process.platform,
  env: process.env,
  home: homedir(),
  versionsIn: (dir) => {
    try {
      return readdirSync(dir);
    } catch {
      return [];
    }
  },
}).find((path) => existsSync(path));

const nextItem = (stream: { values: unknown[]; next: (index?: number) => Promise<unknown> }) => stream.next(stream.values.length);

const opened = async () => {
  const agent = await startAgentEngine(chrome === undefined ? {} : { env: { UNFRAMED_CHROME_PATH: chrome } });
  const link = await outsideLink(agent);
  const session = await link.open();
  const made = await link.call(session, "canvas_write", { project: PROJECT, ops: [prompt("new:a", "first"), prompt("new:b", "second")] });
  const ids = made.value.ids as Record<string, string>;
  const page = await link.call(session, "page_write", { project: PROJECT, title: "Landing", html: "<!doctype html><h1>Welcome</h1>" });
  return { agent, link, session, a: ids["new:a"]!, b: ids["new:b"]!, page: page.value.shapeId as string };
};

/** A window open on the project, which draws the next snapshot it is asked for. */
const drawNext = async (agent: Awaited<ReturnType<typeof startAgentEngine>>) => {
  const stream = agent.rpc.subscribe("selection.subscribe", { project: PROJECT, windowId: "window-1" });
  await agent.rpc.call("selection.report", { project: PROJECT, windowId: "window-1", shapeIds: [] });
  return {
    answer: async () => {
      const asked = (await nextItem(stream)) as { kind: string; requestId: string };
      expect(asked.kind).toBe("snapshot");
      await agent.rpc.call("selection.snapshotResult", { requestId: asked.requestId, png: "iVBORw0KGgo=", width: 10, height: 10 });
    },
    close: () => stream.close(),
  };
};

describe("outside agents open a design link (link_read)", () => {
  it("is on the outside list with only a link, no project", async () => {
    const { link, session } = await opened();
    const tool = (await link.list(session)).find((each) => each.name === "link_read");
    expect(tool?.inputSchema.required).toEqual(["link"]);
  });

  it("refuses text that is not a link, and a link to a project that does not exist", async () => {
    const { link, session } = await opened();
    for (const text of ["", "default", "https://example.com", "unframed://project/default/frame/a"]) {
      const answer = await link.call(session, "link_read", { link: text });
      expect(answer.isError, text).toBe(true);
      expect(answer.value.error).toMatch(/is not an Unframed link\. Ask the person to use Copy link in Unframed; a link starts with unframed:\/\/project\/\.$/);
    }
    const gone = await link.call(session, "link_read", { link: "unframed://project/nowhere" });
    expect(gone).toMatchObject({ isError: true, value: { error: 'no project named "nowhere"; call projects_list for the names' } });
  });

  it("answers a project link with what canvas_read answers", async () => {
    const { link, session, a, b, page } = await opened();
    const answer = await link.call(session, "link_read", { link: designLink({ kind: "project", project: PROJECT }) });
    expect(answer.isError).toBe(false);
    expect(answer.value.link).toEqual({ kind: "project", project: PROJECT });
    const ids = (answer.value.canvas.shapes as Array<{ id: string }>).map((shape) => shape.id);
    expect(ids).toEqual(expect.arrayContaining([a, b, page]));
    expect(answer.value.canvas).toEqual((await link.call(session, "canvas_read", { project: PROJECT })).value);
  });

  it.runIf(chrome !== undefined)("answers a page link with the page's HTML and a picture of it as it renders", { timeout: 60_000 }, async () => {
    const { link, session, page } = await opened();
    const answer = await link.call(session, "link_read", { link: `unframed://project/${PROJECT}/page/${page}` });
    expect(answer.isError).toBe(false);
    expect(answer.value.page).toEqual((await link.call(session, "page_read", { project: PROJECT, shapeId: page })).value);
    expect(answer.value.page).toMatchObject({ shapeId: page, title: "Landing", html: expect.stringContaining("Welcome</h1>") });
    expect(answer.value.snapshot).toMatchObject({ from: "preview" });
    expect(answer.images).toHaveLength(1);
    expect(answer.images[0]!.mimeType).toBe("image/png");
  });

  it.runIf(chrome === undefined)("answers a page link with the page's HTML and the open window's picture of it, or says why there is none", async () => {
    const { agent, link, session, page } = await opened();
    const text = `unframed://project/${PROJECT}/page/${page}`;
    const alone = await link.call(session, "link_read", { link: text });
    expect(alone.isError).toBe(false);
    expect(alone.value.page).toEqual((await link.call(session, "page_read", { project: PROJECT, shapeId: page })).value);
    expect(alone.value.page).toMatchObject({ shapeId: page, title: "Landing", html: expect.stringContaining("Welcome</h1>") });
    expect(alone.value.snapshot).toEqual({ from: "canvas", error: NO_WINDOW });
    expect(alone.images).toEqual([]);

    const window = await drawNext(agent);
    const call = link.call(session, "link_read", { link: text });
    await window.answer();
    const drawn = await call;
    expect(drawn.value.snapshot).toMatchObject({ from: "canvas", width: 10, height: 10, shapes: expect.arrayContaining([page]) });
    expect(drawn.images).toEqual([{ data: "iVBORw0KGgo=", mimeType: "image/png" }]);
    await window.close();
  });

  it("refuses a page link to a page that does not exist", async () => {
    const { link, session } = await opened();
    const missing = await link.call(session, "link_read", { link: `unframed://project/${PROJECT}/page/nope` });
    expect(missing).toMatchObject({ isError: true, value: { error: expect.stringContaining("nope") } });
  });

  it("answers a shapes link with those shapes and a picture of them, and refuses one that names a deleted shape", async () => {
    const { agent, link, session, a, b } = await opened();
    const window = await drawNext(agent);
    const call = link.call(session, "link_read", { link: designLink({ kind: "shapes", project: PROJECT, shapes: [a, b] }) });
    await window.answer();
    const answer = await call;
    expect(answer.isError).toBe(false);
    expect((answer.value.shapes as Array<{ id: string; text: string }>).map((shape) => [shape.id, shape.text])).toEqual([
      [a, "first"],
      [b, "second"],
    ]);
    expect(answer.images).toHaveLength(1);
    await window.close();

    const gone = await link.call(session, "link_read", { link: designLink({ kind: "shapes", project: PROJECT, shapes: [a, "zz9"] }) });
    expect(gone).toMatchObject({ isError: true, value: { error: `no shape with the id zz9 in ${PROJECT}; it may have been deleted. Call canvas_read for the ids.` } });
  });
});

describe("a page link's picture", () => {
  const PNG = { data: "iVBORw0KGgo=", mimeType: "image/png" };
  const fake = (name: string, answer: ToolAnswer, calls: string[]): McpTool => ({
    name,
    description: "",
    inputSchema: {},
    call: async () => {
      calls.push(name);
      return answer;
    },
  });
  const tools = (preview: ToolAnswer, calls: string[]) => [
    fake("page_read", { value: { shapeId: "landing", title: "Landing", file: "1-landing.html", html: "<h1>Welcome</h1>" } }, calls),
    fake("preview_open", preview, calls),
    fake("preview_snapshot", { value: { screenshot: { mimeType: "image/png", width: 1280, height: 800 } }, images: [PNG] }, calls),
    fake("canvas_snapshot", { value: { width: 10, height: 10, shapes: ["landing"] }, images: [{ ...PNG, data: "AA==" }] }, calls),
  ];
  const binding = { project: PROJECT, chatId: "chat" };
  const link = { link: `unframed://project/${PROJECT}/page/landing` };

  it("is the preview's render when a preview opens", async () => {
    const calls: string[] = [];
    const answer = await linkReadTool(() => tools({ value: { url: "http://127.0.0.1/p" } }, calls)).call(binding, link);
    expect(answer.value).toMatchObject({ page: { title: "Landing" }, snapshot: { from: "preview", width: 1280, height: 800 } });
    expect(answer.images).toEqual([PNG]);
    expect(calls).toEqual(["page_read", "preview_open", "preview_snapshot"]);
  });

  it("is the open window's drawing when no preview opens", async () => {
    const calls: string[] = [];
    const answer = await linkReadTool(() => tools({ value: { error: "No Chrome" }, isError: true }, calls)).call(binding, link);
    expect(answer.value).toMatchObject({ snapshot: { from: "canvas", width: 10 } });
    expect(answer.images).toEqual([{ ...PNG, data: "AA==" }]);
    expect(calls).toEqual(["page_read", "preview_open", "canvas_snapshot"]);
  });
});
