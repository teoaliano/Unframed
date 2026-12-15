import type { TLRecord } from "@tldraw/tlschema";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { componentShape, groupShape, pageShape, promptShape, screenShape, videoShape } from "./canvasRecords.ts";
import { startEngine, type TestEngine } from "./harness.ts";
import { connectTab } from "./syncClient.ts";

const pushOne = async (engine: TestEngine, record: TLRecord) => {
  const tab = await connectTab(engine.port, "board");
  await tab.loaded;
  const verdict = await tab.pushRaw([record]);
  await tab.close();
  return verdict;
};

const stored = async (engine: TestEngine, id: string) => {
  const reader = await connectTab(engine.port, "board");
  await reader.loaded;
  const record = reader.get(id);
  await reader.close();
  return record;
};

describe("the canvas schema in the room", () => {
  let engine: TestEngine;
  beforeAll(async () => {
    engine = await startEngine();
    await (await engine.rpc()).call("projects.create", { name: "board" });
  });
  afterAll(() => engine.dispose());

  it("serves the Unframed shapes and their migration sequences to every tab", async () => {
    const tab = await connectTab(engine.port, "board");
    await tab.loaded;
    const connect = tab.received.find((message) => message.type === "connect");
    const sequences = Object.keys(connect?.schema?.sequences ?? {});
    expect(sequences).toEqual(expect.arrayContaining(["com.tldraw.shape.page", "com.tldraw.shape.motion", "com.tldraw.shape.text", "com.tldraw.shape.frame"]));
    expect(sequences).not.toContain("com.tldraw.shape.embed");
    expect(sequences).not.toContain("com.tldraw.shape.bookmark");
    await tab.close();
  });

  it("keeps valid prompts, videos, groups, pages and motions", async () => {
    const records = [
      promptShape("p", "100", "a fox", {}, { sized: true, unframed: { note: 1 } }),
      videoShape("v", "101", null),
      groupShape("g", "hero-shots"),
      pageShape("pg", "102", { file: "1-landing.html", title: "landing", fileName: "landing.html" }),
      { ...pageShape("m", "103", { dials: { speed: 2 } }), type: "motion" } as TLRecord,
    ];
    for (const record of records) expect(await pushOne(engine, record)).toBe("committed");
    expect(await stored(engine, "shape:m")).toMatchObject({ type: "motion", props: { dials: { speed: 2 } } });
  });

  it("keeps a component shape whose tag follows the tag rule, and refuses one that breaks it", async () => {
    expect(await pushOne(engine, componentShape("c-ok", "uf-price-card", { file: "1-price-card.html", title: "Price card" }))).toBe("committed");
    expect(await stored(engine, "shape:c-ok")).toMatchObject({ type: "component", props: { tag: "uf-price-card" } });
    for (const file of ['x.html" onload="alert(1)" x="', "../secret.html", "1-price-card.js", ""]) {
      const expected = file === "" ? "committed" : { closed: "INVALID_RECORD" };
      expect(await pushOne(engine, componentShape(`c-file-${file.length}`, "uf-file-check", { file, title: "File" }))).toEqual(expected);
    }
    for (const tag of ["button", "uf-Button", "uf-", "uf-a--b", `uf-${"a".repeat(50)}`]) {
      const record = componentShape(`c-${tag.length}`, tag);
      expect(await pushOne(engine, record)).toEqual({ closed: "INVALID_RECORD" });
      expect(await stored(engine, record.id)).toBeUndefined();
    }
  });

  it("keeps a page with its locked element ids and refuses locks that are not a list of strings", async () => {
    const locked = pageShape("locked", "107", { file: "1-x.html", lockedElements: ["hf-aaaa", "hf-bbbb"] });
    expect(await pushOne(engine, locked)).toBe("committed");
    expect(await stored(engine, "shape:locked")).toMatchObject({ props: { lockedElements: ["hf-aaaa", "hf-bbbb"] } });
    const notList = pageShape("locked-bad", "108", { lockedElements: "hf-aaaa" });
    expect(await pushOne(engine, notList)).toEqual({ closed: "INVALID_RECORD" });
    expect(await stored(engine, "shape:locked-bad")).toBeUndefined();
  });

  it("keeps a page's scale on the canvas, reads a page without one as unscaled, and refuses a scale outside 10 % to 400 %", async () => {
    expect(await pushOne(engine, pageShape("scaled", "109", { file: "1-x.html", scale: 0.5 }))).toBe("committed");
    expect(await stored(engine, "shape:scaled")).toMatchObject({ props: { scale: 0.5 } });
    expect(await pushOne(engine, pageShape("unscaled", "110", { file: "1-x.html" }))).toBe("committed");
    expect((await stored(engine, "shape:unscaled"))?.props).not.toHaveProperty("scale");
    for (const [id, scale] of [["tiny", 0.01], ["huge", 8], ["word", "half"]] as const) {
      expect(await pushOne(engine, pageShape(id, "111", { scale }))).toEqual({ closed: "INVALID_RECORD" });
      expect(await stored(engine, `shape:${id}`)).toBeUndefined();
    }
  });

  it("refuses a prompt with no ref, a page whose file is a path, a meta field outside meta.unframed and an embed", async () => {
    const withoutRef = { ...promptShape("no-ref", "1", "x"), meta: {} } as TLRecord;
    const pathFile = pageShape("bad-file", "104", { file: "../escape.html" });
    const strayMeta = promptShape("stray", "105", "x", {}, { colour: "red" });
    const embed = { ...pageShape("embed", "106"), type: "embed", props: { w: 10, h: 10, url: "https://x.example" } } as unknown as TLRecord;
    for (const record of [withoutRef, pathFile, strayMeta, embed]) {
      expect(await pushOne(engine, record)).toEqual({ closed: "INVALID_RECORD" });
      expect(await stored(engine, record.id)).toBeUndefined();
    }
  });

  it("keeps a Screen without a mode, refuses one that carries a mode, and drops the mode from a Screen sent by a tab on the schema before", async () => {
    expect(await pushOne(engine, screenShape("s-plain"))).toBe("committed");
    expect(await pushOne(engine, screenShape("s-mode", { mode: "edit" }))).toEqual({ closed: "INVALID_RECORD" });
    const older = await connectTab(engine.port, "board", { sequences: { "com.tldraw.shape.screen": 1 } });
    await older.loaded;
    expect(await older.pushRaw([screenShape("s-older", { mode: "edit" })])).toBe("committed");
    await older.close();
    const kept = await stored(engine, "shape:s-older");
    expect(kept.props).toMatchObject({ instance: "i1", route: "/" });
    expect(kept.props).not.toHaveProperty("mode");
  });
});
