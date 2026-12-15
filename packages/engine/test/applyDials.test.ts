import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { BRIDGE_TAG } from "@unframed/domain";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { pageShape } from "./canvasRecords.ts";
import { startEngine, type TestEngine } from "./harness.ts";
import { connectTab } from "./syncClient.ts";

const tuned = (config: string) => `${BRIDGE_TAG}\n<h1 data-hf-id="hf-aaaa">Hi</h1>\n<script>\nunframed.dials("Look", ${config}, function (v) {});\n</script>`;

describe("artifact.applyDials: Apply writes the tuned values into the file as its defaults", () => {
  let engine: TestEngine;
  let folder: string;
  let rpc: Awaited<ReturnType<TestEngine["rpc"]>>;

  beforeAll(async () => {
    engine = await startEngine({ env: { UNFRAMED_TEST_CANVAS: "1" } });
    rpc = await engine.rpc();
    await rpc.call("projects.create", { name: "board" });
    folder = join(engine.dataDir, "output", "board");
    await writeFile(join(folder, "1-look.html"), tuned(`{ size: [12, 8, 40], base: [n, 0, 9] }`));
    await writeFile(join(folder, "1-plainlook.html"), tuned(`{ size: [12, 8, 40] }`));
    await writeFile(join(folder, "1-none.html"), `${BRIDGE_TAG}\n<h1 data-hf-id="hf-aaaa">Hi</h1>`);
    const tab = await connectTab(engine.port, "board");
    await tab.loaded;
    await tab.pushRaw([
      pageShape("look", "100", { file: "1-look.html", title: "Look" }),
      pageShape("plainlook", "101", { file: "1-plainlook.html", title: "Plain look" }),
      pageShape("none", "102", { file: "1-none.html", title: "None" }),
    ]);
    await tab.close();
  });
  afterAll(() => engine.dispose());

  it("writes a new version with the new defaults, names what it wrote and what it left, and leaves the base file alone", async () => {
    const answer = await rpc.call("artifact.applyDials", { project: "board", shapeId: "shape:look", baseFile: "1-look.html", values: { size: 20, base: 3 } });
    expect(answer.file).not.toBe("1-look.html");
    expect(answer.written).toEqual(["size"]);
    expect(answer.skipped).toEqual([{ path: "base", reason: expect.any(String) }]);
    expect(await readFile(join(folder, answer.file), "utf8")).toContain(`{ size: [20, 8, 40], base: [n, 0, 9] }`);
    expect(await readFile(join(folder, "1-look.html"), "utf8")).toContain(`{ size: [12, 8, 40], base: [n, 0, 9] }`);
    const sidecar = JSON.parse(await readFile(join(folder, answer.file.replace(/\.html$/, ".json")), "utf8"));
    expect(sidecar).toMatchObject({ source: "edit", kind: "page", of: "1-look.html", shapeId: "shape:look", edits: ["Applied size"] });
  });

  it("writes nothing and answers the base file when no value can be written", async () => {
    const answer = await rpc.call("artifact.applyDials", { project: "board", shapeId: "shape:look", baseFile: "1-look.html", values: { base: 3 } });
    expect(answer).toEqual({ file: "1-look.html", written: [], skipped: [{ path: "base", reason: expect.any(String) }] });
  });

  it("refuses when the shape moved on to another file", async () => {
    await expect(rpc.call("artifact.applyDials", { project: "board", shapeId: "shape:plainlook", baseFile: "0-older.html", values: { size: 20 } })).rejects.toMatchObject({ code: "conflict" });
  });

  it("writes nothing and skips every value when the file has no dials call it can find", async () => {
    const answer = await rpc.call("artifact.applyDials", { project: "board", shapeId: "shape:none", baseFile: "1-none.html", values: { size: 20 } });
    expect(answer).toEqual({ file: "1-none.html", written: [], skipped: [{ path: "size", reason: expect.any(String) }] });
  });

  it("works with every feature flag off, since it ships", async () => {
    const plain = await startEngine({ env: { UNFRAMED_TEST_CANVAS: "1", UNFRAMED_FEATURES: "" } });
    try {
      const client = await plain.rpc();
      await client.call("projects.create", { name: "board" });
      await writeFile(join(plain.dataDir, "output", "board", "1-look.html"), tuned(`{ size: [12, 8, 40] }`));
      const tab = await connectTab(plain.port, "board");
      await tab.loaded;
      await tab.pushRaw([pageShape("look", "100", { file: "1-look.html", title: "Look" })]);
      await tab.close();
      const answer = await client.call("artifact.applyDials", { project: "board", shapeId: "shape:look", baseFile: "1-look.html", values: { size: 30 } });
      expect(answer.written).toEqual(["size"]);
    } finally {
      await plain.dispose();
    }
  });
});
