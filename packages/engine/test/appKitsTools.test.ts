import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { scriptFolder, startAgentEngine, type AgentEngine } from "./agent.ts";
import { roomShape, toolResults } from "./agentCanvas.ts";
import { pageShape } from "./canvasRecords.ts";

const PROJECT = "board";
const TOKENED = `<!doctype html><html><head><script src="unframed-tokens.js"></script></head><body>x</body></html>`;

const kitBody = (name: string, primary: string) => ({ name, modes: ["light", "dark"], tokens: [{ path: "color/brand/primary", type: "color" as const, values: { light: primary, dark: "#000000" } }] });

const turn = async (tools: Array<{ name: string; input: Record<string, unknown> }>) =>
  startAgentEngine({ script: await scriptFolder({ kits: { when: "^go", turns: [{ text: "Done.", tools }] } }), env: { UNFRAMED_FEATURES: "kits-v2" } });

const prepare = async (agent: AgentEngine) => {
  const blue = (await agent.rpc.call("kits.create", { name: "Blue", kit: kitBody("Blue", "#1a73e8") })).kit;
  const red = (await agent.rpc.call("kits.create", { name: "Red", kit: kitBody("Red", "#e81a1a") })).kit;
  await agent.rpc.call("kits.setDefault", { project: PROJECT, id: blue.id });
  await writeFile(join(agent.folder, "1-p.html"), TOKENED);
  await agent.rpc.call("testCanvas.apply", { project: PROJECT, change: { put: [pageShape("p", "p", { file: "1-p.html", title: "P", fileName: "p.html" })], remove: [] }, origin: { kind: "server", id: "t" } });
  const switched = await agent.rpc.call("page.setKit", { project: PROJECT, shapeId: "shape:p", id: red.id });
  await agent.rpc.call("testCanvas.apply", { project: PROJECT, change: { put: [...switched.put], remove: [] }, origin: { kind: "server", id: "t" } });
  return { blue, red };
};

const go = async (agent: AgentEngine) => {
  const chatId = await agent.createChat();
  await agent.send(chatId, "go");
  return { chatId, chat: await agent.settled(chatId, 1) };
};

describe("the agent's kit tools with app-wide kits (kits v2, task 13)", () => {
  it("kit_read answers a page's kit, or the project default, with the kits the project uses", async () => {
    const agent = await turn([
      { name: "kit_read", input: { page: "shape:p" } },
      { name: "kit_read", input: {} },
    ]);
    const { blue, red } = await prepare(agent);
    const [byPage, byDefault] = toolResults((await go(agent)).chat, "kit_read").map((result) => result.result);
    expect(byPage).toMatchObject({ id: red.id, name: "Red", version: 1, modes: ["light", "dark"], tokens: [{ path: "color/brand/primary", css: "--color-brand-primary" }] });
    expect(byPage.kits).toEqual([
      { id: blue.id, name: "Blue", version: 1, pages: 0, default: true },
      { id: red.id, name: "Red", version: 1, pages: 1, default: false },
    ]);
    expect(byDefault).toMatchObject({ id: blue.id, name: "Blue" });
  });

  it("kit_write lands in the kit's draft and leaves the saved kit and every page alone", async () => {
    const agent = await turn([
      { name: "kit_write", input: { kit: "Red", ops: [{ op: "setToken", path: "radius/control", type: "dimension", value: "6px" }] } },
      { name: "kit_write", input: { kit: "Red", ops: [{ op: "setGuidance", guidance: "Calm." }] } },
      { name: "kit_write", input: { kit: "kit-stripe", ops: [{ op: "setGuidance", guidance: "x" }] } },
    ]);
    const { red } = await prepare(agent);
    const results = toolResults((await go(agent)).chat, "kit_write");
    expect(results[0]).toMatchObject({ status: "completed", result: { ok: true, draft: true, kit: red.id } });
    expect(results[2]).toMatchObject({ status: "failed" });
    const saved = (await agent.rpc.call("kits.list")).kits.find((kit) => kit.id === red.id)!;
    expect(saved).toMatchObject({ version: 1, tokens: kitBody("Red", "#e81a1a").tokens });
    expect(saved.draft).toMatchObject({ source: "agent", guidance: "Calm." });
    expect(saved.draft!.tokens.map((token) => token.path)).toEqual(["color/brand/primary", "radius/control"]);
  });

  it("page_kit sets a page's kit by its tag, and the turn's Revert puts the page back", async () => {
    const agent = await turn([{ name: "page_kit", input: { shapeId: "shape:p", kit: "Blue", mode: "dark" } }]);
    const { blue } = await prepare(agent);
    const before = await roomShape(agent, "p");
    const { chatId, chat } = await go(agent);
    expect(toolResults(chat, "page_kit")[0]).toMatchObject({ status: "completed", result: { ok: true, kit: { id: blue.id, name: "Blue", version: 1 } } });
    const after = await roomShape(agent, "p");
    expect(after.meta.unframed.kit).toEqual({ id: blue.id, name: "Blue", version: 1 });
    expect(after.props.mode).toBe("dark");
    expect(await readFile(join(agent.folder, after.props.file), "utf8")).toContain(`data-kit="${blue.id}"`);

    await agent.dispatch({ type: "thread.turn.revert", threadId: chatId, turnCount: 1 });
    await (await agent.watch(chatId)).until((current) => current.turns[0]?.reverted !== undefined, "the revert");
    const reverted = await roomShape(agent, "p");
    expect(reverted.props.file).toBe(before.props.file);
    expect(reverted.meta.unframed.kit).toEqual(before.meta.unframed.kit);
  });
});
