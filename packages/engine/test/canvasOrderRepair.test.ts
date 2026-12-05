import { getIndexBetween } from "@tldraw/utils";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { groupShape, PAGE_ID, promptShape, screenShape } from "./canvasRecords.ts";
import { makeTempDir, startEngine, type TestEngine } from "./harness.ts";
import { connectTab } from "./syncClient.ts";

const siblingIndices = (records: ReadonlyArray<any>, parentId: string): string[] =>
  records
    .filter((record) => record.typeName === "shape" && record.parentId === parentId)
    .map((record) => record.index as string)
    .sort();

const distinct = (indices: ReadonlyArray<string>) => new Set(indices).size === indices.length;

const betweenEachNeighbour = (indices: ReadonlyArray<string>) => indices.slice(1).forEach((index, at) => getIndexBetween(indices[at] as never, index as never));

describe("shape order repair", () => {
  let engine: TestEngine;
  beforeAll(async () => {
    engine = await startEngine({ env: { UNFRAMED_TEST_CANVAS: "1" } });
    await (await engine.rpc()).call("projects.create", { name: "board" });
  });
  afterAll(() => engine.dispose());

  it("moves a shape written at an index a sibling already holds above it, below the next sibling, and leaves other parents alone", async () => {
    const tab = await connectTab(engine.port, "board");
    await tab.loaded;
    await tab.put([
      screenShape("held", {}, { index: "a1" }),
      screenShape("next", {}, { index: "a3" }),
      groupShape("frame", "states", { index: "a4" }),
      promptShape("inside", "301", "in the frame", { index: "a1", parentId: "shape:frame" }),
    ]);
    await tab.put([screenShape("beside", {}, { index: "a1", x: 1400 }), screenShape("twin", {}, { index: "a1", x: 2800 })]);
    await tab.waitFor(() => distinct(siblingIndices(tab.records(), PAGE_ID)));

    expect(tab.get("shape:held").index).toBe("a1");
    expect(tab.get("shape:next").index).toBe("a3");
    expect(tab.get("shape:inside").index).toBe("a1");
    for (const id of ["shape:beside", "shape:twin"]) {
      expect(tab.get(id).index > "a1").toBe(true);
      expect(tab.get(id).index < "a3").toBe(true);
    }
    expect(() => betweenEachNeighbour(siblingIndices(tab.records(), PAGE_ID))).not.toThrow();
    await tab.close();
  });

  it("repairs a board saved with siblings sharing an index when the project opens again", async () => {
    const dataDir = await makeTempDir();
    const first = await startEngine({ dataDir, env: { UNFRAMED_TEST_CANVAS: "1" } });
    const rpc = await first.rpc();
    await rpc.call("projects.create", { name: "saved" });
    const stacked = ["one", "two", "three", "four"].map((id, at) => screenShape(id, {}, { index: "a1", x: at * 1400 }));
    await rpc.call("testCanvas.apply", { project: "saved", change: { put: [...stacked, screenShape("top", {}, { index: "a2" })], remove: [] }, origin: { kind: "system", id: "test-seed" } });
    expect(siblingIndices((await rpc.call("testCanvas.read", { project: "saved" })).records as any[], PAGE_ID)).toEqual(["a1", "a1", "a1", "a1", "a2"]);
    await first.stop();

    const second = await startEngine({ dataDir, env: { UNFRAMED_TEST_CANVAS: "1" } });
    const tab = await connectTab(second.port, "saved");
    await tab.loaded;
    const indices = siblingIndices(tab.records(), PAGE_ID);
    expect(indices).toHaveLength(5);
    expect(distinct(indices)).toBe(true);
    expect(indices[0]).toBe("a1");
    expect(indices.at(-1)).toBe("a2");
    expect(() => betweenEachNeighbour(indices)).not.toThrow();
    await tab.close();
    await second.dispose();
    await first.dispose();
  });
});
