import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { until } from "./agent.ts";
import { pageShape } from "./canvasRecords.ts";
import { makeTempDir, startEngine } from "./harness.ts";

const OFF = "nodes,element-editing";

const oldKit = (name: string, primary: string, from?: unknown) => ({
  format: 1,
  name,
  modes: ["light", "dark"],
  tokens: [{ path: "color/brand/primary", type: "color", values: { light: primary, dark: "#000000" } }],
  ...(from === undefined ? {} : { from }),
});

const documentWith = (kit: unknown) => ({ id: "document:document", typeName: "document", gridSize: 10, name: "", meta: { unframed: { kit } } });

describe("moving older kits onto app-wide kits (kits v2, tasks 11 and 12)", () => {
  it("turns Library kits and project kits into kits, reuses a Library kit with identical tokens, numbers clashes, and leaves the old data in place", async () => {
    const dataDir = await makeTempDir();
    const before = await startEngine({ dataDir, env: { UNFRAMED_FEATURES: OFF, UNFRAMED_TEST_CANVAS: "1" } });
    const old = await before.rpc();
    await old.call("projects.create", { name: "alpha" });
    await old.call("projects.create", { name: "beta" });
    await old.call("testCanvas.apply", { project: "alpha", change: { put: [documentWith(oldKit("Brand", "#1a73e8"))], remove: [] }, origin: { kind: "server", id: "t" } });
    const { preset } = await old.call("kit.saveToLibrary", { project: "alpha", name: "Brand", summary: "" });
    const linked = oldKit("Linked brand", "#1a73e8", { presetId: preset.id, revision: 1, base: { modes: ["light", "dark"], tokens: oldKit("x", "#1a73e8").tokens } });
    await writeFile(join(dataDir, "output", "beta", "1-p.html"), `<!doctype html><html><head><script src="unframed-tokens.js"></script></head><body>x</body></html>`);
    await old.call("testCanvas.apply", {
      project: "beta",
      change: { put: [documentWith(linked), pageShape("p", "p", { file: "1-p.html", title: "P", fileName: "p.html" })], remove: [] },
      origin: { kind: "server", id: "t" },
    });
    const presetsBefore = await readFile(join(dataDir, "output", "presets.json"), "utf8");
    await before.dispose();

    const after = await startEngine({ dataDir, env: { UNFRAMED_FEATURES: `${OFF},kits-v2`, UNFRAMED_TEST_CANVAS: "1" } });
    const rpc = await after.rpc();
    const libraryKit = await until(async () => (await rpc.call("kits.list")).kits.find((kit) => !kit.shipped && kit.name === "Brand"), "the Library kit as a kit");
    expect(libraryKit).toMatchObject({ version: 1, tokens: oldKit("x", "#1a73e8").tokens });

    const alpha = await until(async () => {
      const answer = await rpc.call("kits.project", { project: "alpha" });
      return answer.defaultKit === null ? undefined : answer;
    }, "alpha's default kit");
    const alphaKit = (await rpc.call("kits.list")).kits.find((kit) => kit.id === alpha.defaultKit)!;
    expect(alphaKit.name).toBe("Brand 2");

    const beta = await until(async () => {
      const answer = await rpc.call("kits.project", { project: "beta" });
      return answer.defaultKit === null ? undefined : answer;
    }, "beta's default kit");
    expect(beta).toEqual({ defaultKit: libraryKit.id, used: [{ id: libraryKit.id, pages: 1 }] });

    const records = (await rpc.call("testCanvas.read", { project: "beta" })).records as any[];
    expect(records.find((record) => record.id === "shape:p").meta.unframed.kit).toEqual({ id: libraryKit.id, name: "Brand", version: 1 });
    expect(records.find((record) => record.typeName === "document").meta.unframed.kit).toMatchObject({ name: "Linked brand" });
    expect(await readFile(join(dataDir, "output", "beta", "1-p.html"), "utf8")).not.toContain("data-kit");
    expect(await readFile(join(dataDir, "output", "presets.json"), "utf8")).toBe(presetsBefore);
    expect((await rpc.call("kits.list")).kits.filter((kit) => !kit.shipped)).toHaveLength(2);
    await after.dispose();

    const again = await startEngine({ dataDir, env: { UNFRAMED_FEATURES: `${OFF},kits-v2`, UNFRAMED_TEST_CANVAS: "1" } });
    await (await again.rpc()).call("kits.project", { project: "alpha" });
    expect((await (await again.rpc()).call("kits.list")).kits.filter((kit) => !kit.shipped)).toHaveLength(2);
  });
});
