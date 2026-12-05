import { describe, expect, it } from "vitest";
import { scriptFolder, startAgentEngine, until } from "./agent.ts";
import { startEngine } from "./harness.ts";

const BRAND = "# Vercel\n\nThe background is pure white (#FFFFFF) and text is near black (#171717). Dark mode flips them.";

const EXTRACTED = JSON.stringify({
  name: "Vercel",
  modes: ["light", "dark"],
  tokens: [
    { path: "color/background", type: "color", values: { light: "#FFFFFF", dark: "#000000" } },
    { path: "color/text", type: "color", values: { light: "#171717", dark: "#EDEDED" } },
    { path: "radius/control", type: "dimension", value: "6px" },
    { path: "color/broken", type: "color", value: "not a colour" },
  ],
});

const scripts = (extraDelayMs = 0) =>
  scriptFolder({
    extract: { when: "^Extract the design tokens", turns: [{ text: `\`\`\`json\n${EXTRACTED}\n\`\`\``, ...(extraDelayMs === 0 ? {} : { delayMs: extraDelayMs }) }] },
    summary: { when: "^Summarise the design guidance", turns: [{ text: "Stark, quiet and precise. Generous white space, one accent." }] },
  });

describe("the kit jobs on the connected agent (kits v2, tasks 17 and 18)", () => {
  it("extracts a brand file into a draft on a new kit, with its themes as modes and token references in the guidance", async () => {
    const agent = await startAgentEngine({ script: await scripts(), env: { UNFRAMED_FEATURES: "kits-v2" } });
    const job = agent.rpc.subscribe("kits.extract", { text: BRAND });
    await job.ended();
    expect(job.values[0]).toEqual({ stage: "reading" });
    const done = job.values[1]!;
    if (done.stage !== "done") throw new Error(JSON.stringify(done));
    expect(done).toMatchObject({ added: 3, skipped: 1 });
    expect(done.kit).toMatchObject({ name: "Vercel 2", version: 1, tokens: [], draft: { source: "extraction", modes: ["light", "dark"] } });
    expect(done.kit.draft!.tokens.map((token) => token.path)).toEqual(["color/background", "color/text", "radius/control"]);
    expect(done.kit.draft!.guidance).toBe(BRAND.replace("#FFFFFF", "var(--color-background)").replace("#171717", "var(--color-text)"));

    const saved = await agent.rpc.call("kits.saveDraft", { id: done.kit.id });
    expect(saved.kit).toMatchObject({ version: 2, modes: ["light", "dark"] });
  });

  it("extracts into the draft of a kit that exists, and refuses a shipped kit", async () => {
    const agent = await startAgentEngine({ script: await scripts(), env: { UNFRAMED_FEATURES: "kits-v2" } });
    const { kit } = await agent.rpc.call("kits.create", { name: "Mine", kit: { name: "Mine", modes: ["default"], tokens: [], guidance: BRAND } });
    const job = agent.rpc.subscribe("kits.extract", { id: kit.id, text: BRAND });
    await job.ended();
    expect(job.values[1]).toMatchObject({ stage: "done", kit: { id: kit.id, version: 1, draft: { guidance: expect.stringContaining("var(--color-background)") } } });

    const shipped = agent.rpc.subscribe("kits.extract", { id: "kit-stripe", text: BRAND });
    await shipped.ended();
    expect(shipped.values[1]).toEqual({ stage: "failed", message: "Shipped kits are read-only. Duplicate it to edit." });
  });

  it("stops a running extraction and leaves no kit behind", async () => {
    const agent = await startAgentEngine({ script: await scripts(3_000), env: { UNFRAMED_FEATURES: "kits-v2" } });
    const before = (await agent.rpc.call("kits.list")).kits.length;
    const job = agent.rpc.subscribe("kits.extract", { text: BRAND });
    expect(await job.next(0)).toEqual({ stage: "reading" });
    await job.close();
    await new Promise((resolve) => setTimeout(resolve, 4_000));
    expect((await agent.rpc.call("kits.list")).kits.length).toBe(before);
  });

  it("says extraction needs an agent when none is connected", async () => {
    const engine = await startEngine({ env: { UNFRAMED_FEATURES: "kits-v2", UNFRAMED_TEST_CANVAS: "1", CLAUDE_PATH: "/nonexistent/claude", CODEX_PATH: "/nonexistent/codex" } });
    const rpc = await engine.rpc();
    const job = rpc.subscribe("kits.extract", { text: BRAND });
    await job.ended();
    expect(job.values.at(-1)).toEqual({ stage: "failed", message: "Extracting tokens needs Claude or Codex connected. Connect one in Settings." });
  });

  it("writes a guidance summary for each saved version", async () => {
    const agent = await startAgentEngine({ script: await scripts(), env: { UNFRAMED_FEATURES: "kits-v2" } });
    const { kit } = await agent.rpc.call("kits.create", { name: "Mine", kit: { name: "Mine", modes: ["default"], tokens: [], guidance: BRAND } });
    const summarised = await until(async () => (await agent.rpc.call("kits.list")).kits.find((entry) => entry.id === kit.id && entry.guidanceSummary !== undefined), "a summary on version 1");
    expect(summarised).toMatchObject({ version: 1, guidanceSummary: "Stark, quiet and precise. Generous white space, one accent." });
    await agent.rpc.call("kits.save", { id: kit.id, kit: { name: "Mine", modes: ["default"], tokens: [], guidance: `${BRAND} More.` } });
    await until(async () => (await agent.rpc.call("kits.list")).kits.find((entry) => entry.id === kit.id && entry.version === 2 && entry.guidanceSummary !== undefined), "a summary on version 2");
  });
});
