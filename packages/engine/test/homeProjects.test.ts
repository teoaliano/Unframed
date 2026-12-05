import { describe, expect, it } from "vitest";
import { startEngine } from "./harness.ts";

const DOCUMENT = "document:document";

const definition = {
  name: "Brand",
  modes: ["light", "dark"],
  tokens: [{ path: "color/brand/primary", type: "color" as const, values: { light: "#1a73e8", dark: "#8ab4f8" } }],
  guidance: "Calm and plain.",
};

const kitIn = async (rpc: Awaited<ReturnType<Awaited<ReturnType<typeof startEngine>>["rpc"]>>, project: string) => {
  const { records } = await rpc.call("testCanvas.read", { project });
  return (records as Array<{ id: string; meta?: { unframed?: { kit?: unknown } } }>).find((record) => record.id === DOCUMENT)?.meta?.unframed?.kit;
};

describe("projects.create with a starting kit", () => {
  it("creates the project with the kit, linked to the library entry it came from", async () => {
    const engine = await startEngine({ env: { UNFRAMED_TEST_CANVAS: "1" } });
    const rpc = await engine.rpc();
    expect(await rpc.call("projects.create", { name: "Launch", kit: { presetId: "kit-1", revision: 3, definition } })).toEqual({ name: "launch" });
    expect(await kitIn(rpc, "launch")).toEqual({
      format: 1,
      name: "Brand",
      modes: ["light", "dark"],
      tokens: definition.tokens,
      guidance: "Calm and plain.",
      from: { presetId: "kit-1", revision: 3, base: { modes: ["light", "dark"], tokens: definition.tokens, guidance: "Calm and plain." } },
    });
  });

  it("creates a blank project with no kit", async () => {
    const engine = await startEngine({ env: { UNFRAMED_TEST_CANVAS: "1" } });
    const rpc = await engine.rpc();
    await rpc.call("projects.create", { name: "plain" });
    expect(await kitIn(rpc, "plain")).toBeUndefined();
  });

  it("refuses a kit that breaks a rule, saying the project was still made", async () => {
    const engine = await startEngine({ env: { UNFRAMED_TEST_CANVAS: "1" } });
    const rpc = await engine.rpc();
    const broken = { ...definition, tokens: [{ path: "color/brand/primary", type: "color" as const, value: "#12345" }] };
    await expect(rpc.call("projects.create", { name: "odd", kit: { presetId: "kit-1", revision: 1, definition: broken } })).rejects.toMatchObject({
      code: "bad_request",
      message: expect.stringMatching(/^Created "odd", but could not apply the kit: /),
    });
    expect(await rpc.call("projects.list")).toEqual({ projects: ["odd"], kinds: { odd: "whiteboard" } });
  });
});

describe("project folders", () => {
  const folders = { folders: [{ id: "f1", name: "Brand", color: "#d6409f" }], members: { board: "f1" } };

  it("keeps a renamed project in its folder", async () => {
    const engine = await startEngine();
    const rpc = await engine.rpc();
    await rpc.call("projects.create", { name: "board" });
    await rpc.call("preferences.set", { key: "home.folders", value: folders });
    await rpc.call("projects.rename", { name: "board", to: "Final Board" });
    expect((await rpc.call("preferences.get", { keys: ["home.folders"] })).values["home.folders"]).toEqual({ ...folders, members: { "final-board": "f1" } });
  });

  it("drops a deleted project from its folder and keeps the folder", async () => {
    const engine = await startEngine();
    const rpc = await engine.rpc();
    await rpc.call("projects.create", { name: "board" });
    await rpc.call("preferences.set", { key: "home.folders", value: folders });
    await rpc.call("projects.delete", { name: "board" });
    expect((await rpc.call("preferences.get", { keys: ["home.folders"] })).values["home.folders"]).toEqual({ ...folders, members: {} });
  });

  it("writes no folders for an install that never made one", async () => {
    const engine = await startEngine();
    const rpc = await engine.rpc();
    await rpc.call("projects.create", { name: "board" });
    await rpc.call("projects.rename", { name: "board", to: "other" });
    expect((await rpc.call("preferences.get", { keys: ["home.folders"] })).values).toEqual({});
  });
});
