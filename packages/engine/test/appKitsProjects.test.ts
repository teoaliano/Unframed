import { readdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { runInNewContext } from "node:vm";
import { asKit, kitStamp } from "@unframed/domain";
import { describe, expect, it } from "vitest";
import { scriptFolder, startAgentEngine, until, type AgentEngine } from "./agent.ts";
import { roomRecords, roomShape } from "./agentCanvas.ts";
import { pageShape } from "./canvasRecords.ts";

const PROJECT = "board";

const kitBody = (name: string, primary: string) => ({ name, modes: ["light", "dark"], tokens: [{ path: "color/brand/primary", type: "color" as const, values: { light: primary, dark: "#000000" } }] });

/** Runs the project's tokens script as a page whose tag carries this data-kit, and answers the CSS it installed. */
const styleFor = (script: string, dataKit: string | null): string => {
  let css = "";
  const style = { id: "", textContent: null as string | null };
  const win = {
    parent: {},
    location: { origin: "http://localhost" },
    document: {
      currentScript: { getAttribute: (name: string) => (name === "data-kit" ? dataKit : null) },
      documentElement: { setAttribute: () => undefined },
      head: { insertBefore: () => undefined, firstChild: null },
      createElement: () => style,
      getElementById: () => null,
    },
    addEventListener: () => undefined,
    dispatchEvent: () => true,
    Event: class {},
    console: { error: () => undefined },
  };
  runInNewContext(script, { window: win });
  css = style.textContent ?? "";
  return css;
};

const scriptOf = (agent: AgentEngine) => readFile(join(agent.folder, "unframed-tokens.js"), "utf8").catch(() => "");

const apply = (agent: AgentEngine, put: unknown[]) => agent.rpc.call("testCanvas.apply", { project: PROJECT, change: { put, remove: [] }, origin: { kind: "server", id: "test" } });

const pageWith = async (agent: AgentEngine, id: string, html: string) => {
  const file = `1-${id}.html`;
  await writeFile(join(agent.folder, file), html);
  await apply(agent, [pageShape(id, id, { file, title: id, fileName: `${id}.html` })]);
  return file;
};

const TOKENED = `<!doctype html><html><head><script src="unframed-tokens.js"></script></head><body>x</body></html>`;

const documentOf = async (agent: AgentEngine) => (await roomRecords(agent)).find((record) => record.typeName === "document");

const start = (script?: string) => startAgentEngine({ ...(script === undefined ? {} : { script }), env: { UNFRAMED_FEATURES: "kits-v2", UNFRAMED_TEST_RENDERER: "ok" } });

describe("a project's kits (kits v2, tasks 6 to 10)", () => {
  it("records the project's default kit and gives it to a page the agent writes", async () => {
    const page = `<!doctype html><html><head><title>P</title></head><body><h1 style="color: var(--color-brand-primary)">Hi</h1></body></html>`;
    const agent = await start(await scriptFolder({ write: { when: "^go", turns: [{ text: "Done.", tools: [{ name: "page_write", input: { html: page, title: "Pricing" } }] }] } }));
    const { kit } = await agent.rpc.call("kits.create", { name: "Blue", kit: kitBody("Blue", "#1a73e8") });
    await agent.rpc.call("kits.setDefault", { project: PROJECT, id: kit.id });
    expect(await agent.rpc.call("kits.project", { project: PROJECT })).toEqual({ defaultKit: kit.id, used: [] });
    expect((await documentOf(agent)).meta.unframed).toMatchObject({ defaultKit: { id: kit.id }, kits: { [kit.id]: { name: "Blue", version: 1 } } });

    const chatId = await agent.createChat();
    await agent.send(chatId, "go");
    await agent.settled(chatId, 1);
    const written = (await roomRecords(agent)).find((record) => record.type === "page");
    expect(written.meta.unframed.kit).toEqual({ id: kit.id, name: "Blue", version: 1 });
    expect(await readFile(join(agent.folder, written.props.file), "utf8")).toContain(`<script src="unframed-tokens.js" data-kit="${kit.id}">`);
    expect(await agent.rpc.call("kits.project", { project: PROJECT })).toEqual({ defaultKit: kit.id, used: [{ id: kit.id, pages: 1 }] });
  });

  it("writes one tokens script with every kit the project uses, and a page picks its kit with data-kit", async () => {
    const agent = await start();
    const blue = (await agent.rpc.call("kits.create", { name: "Blue", kit: kitBody("Blue", "#1a73e8") })).kit;
    const red = (await agent.rpc.call("kits.create", { name: "Red", kit: kitBody("Red", "#e81a1a") })).kit;
    await agent.rpc.call("kits.setDefault", { project: PROJECT, id: blue.id });
    await pageWith(agent, "p2", TOKENED);
    const switched = await agent.rpc.call("page.setKit", { project: PROJECT, shapeId: "shape:p2", id: red.id });
    await apply(agent, [...switched.put]);

    const script = await until(async () => {
      const text = await scriptOf(agent);
      return text.includes("#e81a1a") && text.includes("#1a73e8") ? text : undefined;
    }, "a script with both kits");
    expect(styleFor(script, red.id)).toContain("#e81a1a");
    expect(styleFor(script, null)).toContain("#1a73e8");
    expect(styleFor(script, "a-kit-that-is-gone")).toContain("#1a73e8");
    expect(styleFor(script, "none")).toBe("");
  });

  it("rewrites the script and re-renders the snapshot of a page when a token value of its kit changes", async () => {
    const agent = await start();
    const blue = (await agent.rpc.call("kits.create", { name: "Blue", kit: kitBody("Blue", "#1a73e8") })).kit;
    await agent.rpc.call("kits.setDefault", { project: PROJECT, id: blue.id });
    await pageWith(agent, "p1", TOKENED);
    await until(async () => (await scriptOf(agent)).includes("#1a73e8"), "the first script");

    const saved = await agent.rpc.call("kits.save", { id: blue.id, kit: kitBody("Blue", "#0000ff") });
    await until(async () => (await scriptOf(agent)).includes("#0000ff"), "the script with the new value");
    expect((await documentOf(agent)).meta.unframed.kits[blue.id].version).toBe(saved.kit.version);
    const stamp = kitStamp(asKit(saved.kit));
    await until(async () => {
      const dir = join(agent.folder, ".cache", "snapshots");
      const names = (await readdir(dir).catch(() => [] as string[])).filter((name) => name.endsWith(".png"));
      for (const name of names) if ((await readFile(join(dir, name))).includes(stamp)) return true;
      return undefined;
    }, "a snapshot made with the new kit", 30_000);
  });

  it("switches a page's kit by rewriting only its data-kit, and records the kit it uses", async () => {
    const agent = await start();
    const blue = (await agent.rpc.call("kits.create", { name: "Blue", kit: kitBody("Blue", "#1a73e8") })).kit;
    const red = (await agent.rpc.call("kits.create", { name: "Red", kit: kitBody("Red", "#e81a1a") })).kit;
    await agent.rpc.call("kits.setDefault", { project: PROJECT, id: blue.id });
    const file = await pageWith(agent, "p3", TOKENED);
    const before = await roomShape(agent, "p3");

    const switched = await agent.rpc.call("page.setKit", { project: PROJECT, shapeId: "shape:p3", id: red.id, mode: "dark" });
    expect(switched.kit).toEqual({ id: red.id, name: "Red", version: 1 });
    expect(switched.file).not.toBe(file);
    expect(await readFile(join(agent.folder, switched.file), "utf8")).toBe(TOKENED.replace('<script src="unframed-tokens.js">', `<script src="unframed-tokens.js" data-kit="${red.id}">`));
    expect(await readFile(join(agent.folder, file), "utf8")).toBe(TOKENED);
    expect(switched.put.map((record: any) => record.id)).toEqual(["document:document", "shape:p3"]);

    await apply(agent, [...switched.put]);
    const after = await roomShape(agent, "p3");
    expect(after.props).toMatchObject({ file: switched.file, mode: "dark" });
    expect(after.meta.unframed.kit).toEqual({ id: red.id, name: "Red", version: 1 });

    await apply(agent, [before]);
    expect((await roomShape(agent, "p3")).props.file).toBe(file);

    const none = await agent.rpc.call("page.setKit", { project: PROJECT, shapeId: "shape:p3", id: null });
    expect(none.kit).toEqual({ id: null });
    expect(await readFile(join(agent.folder, none.file), "utf8")).toContain('data-kit="none"');
  });

  it("deletes a kit with its usage counts, and its pages fall back to the project default", async () => {
    const agent = await start();
    const blue = (await agent.rpc.call("kits.create", { name: "Blue", kit: kitBody("Blue", "#1a73e8") })).kit;
    const red = (await agent.rpc.call("kits.create", { name: "Red", kit: kitBody("Red", "#e81a1a") })).kit;
    await agent.rpc.call("kits.setDefault", { project: PROJECT, id: blue.id });
    await pageWith(agent, "p4", TOKENED);
    await apply(agent, [...(await agent.rpc.call("page.setKit", { project: PROJECT, shapeId: "shape:p4", id: red.id })).put]);
    expect(await agent.rpc.call("kits.usage", { id: red.id })).toEqual({ projects: [{ project: PROJECT, pages: 1 }] });

    expect(await agent.rpc.call("kits.remove", { id: red.id })).toEqual({ ok: true, fellBack: 1 });
    await until(async () => (await documentOf(agent)).meta.unframed.kits[red.id] === undefined, "the copy gone from the project");
    await until(async () => !(await scriptOf(agent)).includes("#e81a1a"), "a script without the deleted kit");
    expect((await roomShape(agent, "p4")).meta.unframed.kit).toEqual({ id: red.id, name: "Red", version: 1 });
    expect(await agent.rpc.call("kits.project", { project: PROJECT })).toEqual({ defaultKit: blue.id, used: [{ id: blue.id, pages: 1 }] });
    expect((await agent.rpc.call("kits.list")).kits.some((entry) => entry.id === red.id)).toBe(false);
  });
});
