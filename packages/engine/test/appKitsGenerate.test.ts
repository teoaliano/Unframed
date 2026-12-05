import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { pageShape } from "./canvasRecords.ts";
import { finished, runRequest, startGenerating, until, type Generating } from "./generation.ts";

const kitBody = (name: string, primary: string) => ({ name, modes: ["light", "dark"], tokens: [{ path: "color/brand/primary", type: "color" as const, values: { light: primary, dark: "#000000" } }] });

const promptOf = (generating: Generating, index: number): string => JSON.stringify(generating.requests[index]!.body);


describe("Use kit on a Generate run (kits v2, task 22)", () => {
  it("adds the project default kit's palette to the prompt and stamps the result with the kit", async () => {
    const generating = await startGenerating({ env: { UNFRAMED_FEATURES: "kits-v2" } });
    const { rpc } = generating;
    const blue = (await rpc.call("kits.create", { name: "Blue", kit: kitBody("Blue", "#1a73e8") })).kit;
    await rpc.call("kits.setDefault", { project: "board", id: blue.id });

    const plain = await rpc.call("run.image", runRequest());
    await finished(generating.events, plain.runId);
    expect(promptOf(generating, 0)).not.toContain("Follow the");

    const kitted = await rpc.call("run.image", runRequest({ useKit: {} }));
    await finished(generating.events, kitted.runId);
    expect(promptOf(generating, 1)).toContain("a lone red fox\\n\\nFollow the Blue brand.\\nPalette: brand primary #1a73e8.");
    const records = (await rpc.call("testCanvas.read", { project: "board" })).records as any[];
    const result = records.find((record) => record.id === kitted.placeholders[0]);
    expect(result.meta.unframed.kit).toEqual({ id: blue.id, name: "Blue", version: 1 });
    const sidecar = JSON.parse(await readFile(join(generating.engine.dataDir, "output", "board", result.meta.unframed.result.sidecar), "utf8"));
    expect(sidecar.kit).toEqual({ id: blue.id, name: "Blue", version: 1 });
    expect(records.find((record) => record.id === plain.placeholders[0]).meta.unframed.kit).toBeUndefined();
  });

  it("takes a selected input page's kit and mode over the chip's kit and the default", async () => {
    const generating = await startGenerating({ env: { UNFRAMED_FEATURES: "kits-v2" } });
    const { rpc } = generating;
    const blue = (await rpc.call("kits.create", { name: "Blue", kit: kitBody("Blue", "#1a73e8") })).kit;
    const red = (await rpc.call("kits.create", { name: "Red", kit: kitBody("Red", "#e81a1a") })).kit;
    const green = (await rpc.call("kits.create", { name: "Green", kit: kitBody("Green", "#1ae81a") })).kit;
    await rpc.call("kits.setDefault", { project: "board", id: blue.id });

    const chip = await rpc.call("run.image", runRequest({ useKit: { id: green.id } }));
    await finished(generating.events, chip.runId);
    expect(promptOf(generating, 0)).toContain("Follow the Green brand.");

    await writeFile(join(generating.engine.dataDir, "output", "board", "1-p.html"), "<!doctype html><html><head><script src=\"unframed-tokens.js\"></script></head><body>x</body></html>");
    await rpc.call("testCanvas.apply", { project: "board", change: { put: [pageShape("p", "p", { file: "1-p.html", title: "P", fileName: "p.html" })], remove: [] }, origin: { kind: "server", id: "t" } });
    const switched = await rpc.call("page.setKit", { project: "board", shapeId: "shape:p", id: red.id, mode: "dark" });
    await rpc.call("testCanvas.apply", { project: "board", change: { put: [...switched.put], remove: [] }, origin: { kind: "server", id: "t" } });

    const fromPage = await rpc.call("run.image", runRequest({ sources: ["shape:p"], useKit: { id: green.id } }));
    await finished(generating.events, fromPage.runId);
    expect(promptOf(generating, 1)).toContain("Follow the Red brand.\\nPalette: brand primary #000000.");
  });
});
