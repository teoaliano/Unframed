import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { promptShape, seedSamplePrompts } from "./canvasRecords.ts";
import { CHANGE_ROWS_KEPT } from "../src/canvas/room.ts";
import { startEngine, type TestEngine } from "./harness.ts";
import { connectTab } from "./syncClient.ts";

const changeLog = (engine: TestEngine, project: string) => {
  const db = new DatabaseSync(join(engine.dataDir, "output", project, "unframed.sqlite"), { readOnly: true });
  try {
    return db
      .prepare("SELECT clock, origin_kind, origin_id, at, put, removed FROM canvas_changes ORDER BY clock")
      .all()
      .map((row) => ({
        clock: Number(row.clock),
        origin: { kind: String(row.origin_kind), id: String(row.origin_id) },
        at: String(row.at),
        put: JSON.parse(String(row.put)) as string[],
        removed: JSON.parse(String(row.removed)) as string[],
      }));
  } finally {
    db.close();
  }
};

describe("the canvas change log", () => {
  let engine: TestEngine;
  beforeAll(async () => {
    engine = await startEngine({ env: { UNFRAMED_TEST_CANVAS: "1" } });
    const rpc = await engine.rpc();
    await rpc.call("projects.create", { name: "board" });
    await seedSamplePrompts(rpc, "board");
  });
  afterAll(() => engine.dispose());

  it("records every committed change with its origin: a test seed, a tab's session, an engine-side call", async () => {
    const rpc = await engine.rpc();
    const tab = await connectTab(engine.port, "board", { sessionId: "tab-one" });
    await tab.loaded;
    await tab.put([promptShape("from-tab", "500", "typed")]);
    await tab.remove(["shape:from-tab"]);
    await rpc.call("testCanvas.apply", {
      project: "board",
      change: { put: [promptShape("from-run", "501", "placeholder")], remove: [] },
      origin: { kind: "server", id: "run:r1" },
    });
    await tab.close();

    const log = changeLog(engine, "board");
    expect(log[0]).toMatchObject({ origin: { kind: "system", id: "test-seed" }, put: ["shape:sample-scene", "shape:sample-subject"], removed: [] });
    expect(log.slice(1).map((entry) => ({ origin: entry.origin, put: entry.put, removed: entry.removed }))).toEqual([
      { origin: { kind: "session", id: "tab-one" }, put: ["shape:from-tab"], removed: [] },
      { origin: { kind: "session", id: "tab-one" }, put: [], removed: ["shape:from-tab"] },
      { origin: { kind: "server", id: "run:r1" }, put: ["shape:from-run"], removed: [] },
    ]);
    const clocks = log.map((entry) => entry.clock);
    expect([...clocks].sort((a, b) => a - b)).toEqual(clocks);
    expect(new Set(clocks).size).toBe(clocks.length);
    for (const entry of log) expect(Number.isNaN(Date.parse(entry.at))).toBe(false);
  });

  it("changedSince reports a tab's edit after the clock, and not an engine-side one", async () => {
    const rpc = await engine.rpc();
    const { clock } = await rpc.call("testCanvas.read", { project: "board" });
    const tab = await connectTab(engine.port, "board");
    await tab.loaded;
    const scene = tab.get("shape:sample-scene")!;
    await tab.put([{ ...scene, x: scene.x + 30 } as typeof scene]);
    await rpc.call("testCanvas.apply", {
      project: "board",
      change: { put: [{ ...tab.get("shape:sample-subject")!, y: 999 }], remove: [] },
      origin: { kind: "server", id: "chat:c1" },
    });
    const { ids } = await rpc.call("testCanvas.changedSince", {
      project: "board",
      recordIds: ["shape:sample-scene", "shape:sample-subject", "shape:never"],
      clock,
    });
    expect(ids).toEqual(["shape:sample-scene"]);

    const { clock: later } = await rpc.call("testCanvas.read", { project: "board" });
    expect(
      (await rpc.call("testCanvas.changedSince", { project: "board", recordIds: ["shape:sample-scene"], clock: later })).ids,
    ).toEqual([]);
    await tab.close();
  });

  it("answers the test methods only when the engine runs with UNFRAMED_TEST_CANVAS", async () => {
    const plain = await startEngine();
    const rpc = await plain.rpc();
    await rpc.call("projects.create", { name: "board" });
    await expect(rpc.call("testCanvas.read", { project: "board" })).rejects.toMatchObject({ code: "unavailable" });
    await plain.dispose();
  });
});

describe("trimming the canvas change log", () => {
  const daysAgo = (days: number) => new Date(Date.now() - days * 24 * 60 * 60_000).toISOString();
  const addRows = (engine: TestEngine, project: string, rows: ReadonlyArray<{ clock: number; at: string }>) => {
    const db = new DatabaseSync(join(engine.dataDir, "output", project, "unframed.sqlite"));
    try {
      const insert = db.prepare("INSERT INTO canvas_changes (clock, origin_kind, origin_id, at, put, removed) VALUES (?, 'session', 'tab', ?, '[\"shape:a\"]', '[]')");
      db.exec("BEGIN");
      for (const row of rows) insert.run(row.clock, row.at);
      db.exec("COMMIT");
    } finally {
      db.close();
    }
  };
  const rowsOf = (count: number, from: number, at: string) => Array.from({ length: count }, (_, index) => ({ clock: from + index, at }));

  it("drops, when a project opens, the rows older than the retention age that are not among the newest kept rows", { timeout: 90_000 }, async () => {
    const engine = await startEngine({ env: { UNFRAMED_TEST_CANVAS: "1" } });
    const rpc = await engine.rpc();
    for (const name of ["busy", "quiet"]) {
      await rpc.call("projects.create", { name });
      await seedSamplePrompts(rpc, name);
    }
    const seeded = { busy: changeLog(engine, "busy").length, quiet: changeLog(engine, "quiet").length };
    expect((await engine.stop()).code).toBe(0);
    addRows(engine, "busy", [...rowsOf(8_000, -20_000, daysAgo(40)), ...rowsOf(12_000, -12_000, daysAgo(1))]);
    addRows(engine, "quiet", [...rowsOf(2_000, -11_000, daysAgo(40)), ...rowsOf(9_000, -9_000, daysAgo(1))]);

    const next = await startEngine({ dataDir: engine.dataDir, env: { UNFRAMED_TEST_CANVAS: "1" } });
    try {
      const nextRpc = await next.rpc();
      for (const name of ["busy", "quiet"]) await nextRpc.call("testCanvas.read", { project: name });
      const busy = changeLog(next, "busy");
      expect(busy).toHaveLength(12_000 + seeded.busy);
      expect(busy[0]!.clock).toBe(-12_000);
      const quiet = changeLog(next, "quiet");
      expect(quiet).toHaveLength(CHANGE_ROWS_KEPT);
      expect(quiet[0]!.clock).toBe(-9_000 - (CHANGE_ROWS_KEPT - 9_000 - seeded.quiet));
    } finally {
      await next.dispose();
    }
  });
});
