import { designLink } from "@unframed/domain";
import { describe, expect, it } from "vitest";
import { PROJECT, startAgentEngine } from "./agent.ts";
import { outsideLink } from "./outsideCalls.ts";

const prompt = (id: string, text: string) => ({ type: "create", id, kind: "prompt", x: 0, y: 0, props: { text } });

const NO_WINDOW = "Unframed has no window open on this project, so there is nothing to look at. Ask the person to open the project in Unframed.";

const nextItem = (stream: { values: unknown[]; next: (index?: number) => Promise<unknown> }) => stream.next(stream.values.length);

const opened = async () => {
  const agent = await startAgentEngine();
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

  it("answers a page link with the page's HTML and a picture of it, or says why there is no picture", async () => {
    const { agent, link, session, page } = await opened();
    const text = `unframed://project/${PROJECT}/page/${page}`;
    const alone = await link.call(session, "link_read", { link: text });
    expect(alone.isError).toBe(false);
    expect(alone.value.page).toEqual((await link.call(session, "page_read", { project: PROJECT, shapeId: page })).value);
    expect(alone.value.page).toMatchObject({ shapeId: page, title: "Landing", html: expect.stringContaining("Welcome</h1>") });
    expect(alone.value.snapshot).toEqual({ error: NO_WINDOW });
    expect(alone.images).toEqual([]);

    const window = await drawNext(agent);
    const call = link.call(session, "link_read", { link: text });
    await window.answer();
    const drawn = await call;
    expect(drawn.value.snapshot).toMatchObject({ width: 10, height: 10, shapes: expect.arrayContaining([page]) });
    expect(drawn.images).toEqual([{ data: "iVBORw0KGgo=", mimeType: "image/png" }]);
    await window.close();

    const missing = await link.call(session, "link_read", { link: `unframed://project/${PROJECT}/page/nope` });
    expect(missing.isError).toBe(true);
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
