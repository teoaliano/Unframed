import { existsSync } from "node:fs";
import { readdir, readFile } from "node:fs/promises";
import { join, relative } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { applyMigrations, MIGRATIONS, type Migration } from "../src/projectDatabase.ts";
import { makeTempDir, startEngine } from "./harness.ts";

const readLedger = (path: string) => {
  const db = new DatabaseSync(path, { readOnly: false });
  let ledger;
  try {
    const journal = db.prepare("PRAGMA journal_mode").get() as { journal_mode: string };
    const rows = db.prepare("SELECT id, name, applied_at FROM unframed_migrations ORDER BY id").all();
    ledger = { journal: journal.journal_mode, rows };
  } finally {
    db.close();
  }
  expect([existsSync(`${path}-wal`), existsSync(`${path}-shm`)]).toEqual([false, false]);
  return ledger;
};

describe("project database", () => {
  it("leaves unframed.sqlite in a new project with the migration list applied once, and nothing applied again on restart", async () => {
    const dataDir = await makeTempDir();
    const first = await startEngine({ dataDir });
    await (await first.rpc()).call("projects.create", { name: "Board" });
    expect((await first.stop()).code).toBe(0);

    const folder = join(dataDir, "output", "board");
    expect((await readdir(folder)).sort()).toEqual(["unframed.sqlite"]);
    const before = readLedger(join(folder, "unframed.sqlite"));
    expect(before.journal).toBe("wal");
    expect(before.rows.map((row) => row.id)).toEqual(before.rows.map((_, index) => index + 1));

    const second = await startEngine({ dataDir });
    const rpc = await second.rpc();
    expect(await rpc.call("projects.list")).toEqual({ projects: ["board"], kinds: { board: "whiteboard" } });
    await rpc.call("projects.create", { name: "Other" });
    expect((await second.stop()).code).toBe(0);

    expect(readLedger(join(folder, "unframed.sqlite")).rows).toEqual(before.rows);
    expect(readLedger(join(dataDir, "output", "other", "unframed.sqlite")).rows.map((row) => row.id)).toEqual(
      before.rows.map((row) => row.id),
    );
    const sqliteFiles = (await readdir(folder)).filter((name) => name.includes("sqlite") || name.endsWith(".db"));
    expect(sqliteFiles).toEqual(["unframed.sqlite"]);
  });
});

const tables = (path: string) => {
  const db = new DatabaseSync(path);
  try {
    return db
      .prepare("SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name")
      .all()
      .map((row) => String(row.name));
  } finally {
    db.close();
  }
};

describe("project database migrations", () => {
  it("applies each migration once, records it, and applies nothing again on the next start", async () => {
    const dataDir = await makeTempDir();
    const env = { UNFRAMED_TEST_MIGRATION: "CREATE TABLE probe (id INTEGER PRIMARY KEY)" };
    const first = await startEngine({ dataDir, env });
    await (await first.rpc()).call("projects.create", { name: "One" });
    await first.stop();
    const path = join(dataDir, "output", "one", "unframed.sqlite");
    const ledger = readLedger(path).rows;
    expect(ledger.map((row) => ({ id: row.id, name: row.name }))).toEqual([
      { id: 1, name: "tldraw sync storage" },
      { id: 2, name: "canvas_changes" },
      { id: 3, name: "chat store and turn_changes" },
      { id: 4, name: "legacy_import_report" },
      { id: 5, name: "comment_chats" },
      { id: 6, name: "project_info and repository" },
      { id: 7, name: "instances" },
      { id: 8, name: "repository setup_chat" },
      { id: 9, name: "instances last_used_at" },
      { id: 10, name: "instance_copies" },
      { id: 11, name: "copies of removed instances" },
      { id: 1_000_000, name: "test migration" },
    ]);
    expect(tables(path)).toEqual([
      "canvas_changes",
      "comment_chats",
      "instance_copies",
      "instances",
      "legacy_import_report",
      "orchestration_command_receipts",
      "orchestration_events",
      "probe",
      "project_info",
      "projection_pending_approvals",
      "projection_state",
      "projection_thread_activities",
      "projection_thread_messages",
      "projection_thread_proposed_plans",
      "projection_thread_sessions",
      "projection_threads",
      "projection_turns",
      "provider_session_runtime",
      "repository",
      "tldraw_documents",
      "tldraw_metadata",
      "tldraw_objects",
      "tldraw_tombstones",
      "turn_changes",
      "unframed_migrations",
    ]);

    const second = await startEngine({ dataDir, env });
    await (await second.rpc()).call("projects.create", { name: "Two" });
    await second.stop();
    expect(readLedger(path).rows).toEqual(ledger);
    expect(readLedger(join(dataDir, "output", "two", "unframed.sqlite")).rows.map((row) => row.id)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 1_000_000]);
  });

  it("rolls a failing migration back whole and answers the failure", async () => {
    const engine = await startEngine({
      env: { UNFRAMED_TEST_MIGRATION: "CREATE TABLE probe (id INTEGER); INSERT INTO no_such_table VALUES (1)" },
    });
    const failure = await (await engine.rpc()).call("projects.create", { name: "Broken" }).catch((error: unknown) => error);
    expect(failure).toMatchObject({ code: "internal" });
    expect((failure as Error).message).toMatch(/^Could not create the project: .*no such table: no_such_table/);
    await engine.stop();
    const path = join(engine.dataDir, "output", "broken", "unframed.sqlite");
    expect(tables(path)).not.toContain("probe");
    expect(readLedger(path).rows.map((row) => row.id)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11]);
  });

  it("clears the copy records of Instances removed before removal forgot them, and keeps a live Instance's", async () => {
    const dataDir = await makeTempDir();
    const first = await startEngine({ dataDir });
    await (await first.rpc()).call("projects.create", { name: "Board" });
    await first.stop();
    const path = join(dataDir, "output", "board", "unframed.sqlite");
    const seeded = new DatabaseSync(path);
    const insertInstance = seeded.prepare(
      "INSERT INTO instances (id, branch, base_ref, base_commit, worktree, created_at, removed_at) VALUES (?, ?, 'main', 'abc', ?, '2026-01-01T00:00:00.000Z', ?)",
    );
    insertInstance.run("live", "live", "/tmp/live", null);
    insertInstance.run("gone", "gone", "/tmp/gone", "2026-01-02T00:00:00.000Z");
    const insertCopy = seeded.prepare("INSERT INTO instance_copies (instance, path, sha256) VALUES (?, ?, 'hash')");
    for (const instance of ["live", "gone"]) {
      insertCopy.run(instance, ".unframed/mocks/a.mock.js");
      insertCopy.run(instance, ".env.local");
    }
    seeded.prepare("DELETE FROM unframed_migrations WHERE id = 11").run();
    seeded.close();

    const second = await startEngine({ dataDir, env: { UNFRAMED_TEST_CANVAS: "1" } });
    await (await second.rpc()).call("testCanvas.read", { project: "board" });
    await second.stop();

    const reopened = new DatabaseSync(path);
    try {
      expect(reopened.prepare("SELECT instance, path FROM instance_copies ORDER BY instance, path").all().map((row) => ({ ...row }))).toEqual([
        { instance: "live", path: ".env.local" },
        { instance: "live", path: ".unframed/mocks/a.mock.js" },
      ]);
    } finally {
      reopened.close();
    }
    expect(readLedger(path).rows.map((row) => row.id)).toContain(11);
  });
});

describe("project database after an output folder change", () => {
  it("opens the database in the new folder for a project name already opened in the old one", async () => {
    const engine = await startEngine();
    const rpc = await engine.rpc();
    await rpc.call("projects.create", { name: "Board" });
    const elsewhere = await makeTempDir("unframed-out-");
    await rpc.call("settings.update", { outputDir: elsewhere });
    await rpc.call("projects.create", { name: "Board" });
    expect(await readdir(join(elsewhere, "board"))).toContain("unframed.sqlite");
    expect((await engine.stop()).code).toBe(0);
    expect(readLedger(join(elsewhere, "board", "unframed.sqlite")).journal).toBe("wal");
  });
});

describe("open-project registry", () => {
  it("closes an opened project database on SIGTERM within the budget, leaving no -wal file", async () => {
    const engine = await startEngine();
    await (await engine.rpc()).call("projects.create", { name: "Wal Check" });
    const folder = join(engine.dataDir, "output", "wal-check");
    expect(await readdir(folder)).toContain("unframed.sqlite-wal");

    const started = Date.now();
    const exit = await engine.stop("SIGTERM");
    expect(exit.code).toBe(0);
    expect(Date.now() - started).toBeLessThan(2000);
    expect(await readdir(folder)).toEqual(["unframed.sqlite"]);
    expect(engine.stderr()).toBe("");
  });
});

type Columns = ReadonlyMap<string, { readonly optional: boolean }>;

const schemaOf = (db: DatabaseSync): ReadonlyMap<string, Columns> =>
  new Map(
    db
      .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'")
      .all()
      .map((row) => {
        const table = String(row.name);
        const columns = db.prepare(`SELECT name, "notnull" AS required, dflt_value AS fallback FROM pragma_table_info(?)`).all(table);
        return [table, new Map(columns.map((column) => [String(column.name), { optional: column.required === 0 || column.fallback !== null }]))];
      }),
  );

const breakingChanges = (migrations: ReadonlyArray<Migration>): string[] => {
  const db = new DatabaseSync(":memory:");
  const found: string[] = [];
  try {
    const ordered = [...migrations].sort((a, b) => a.id - b.id);
    let before = schemaOf(db);
    for (const [index, migration] of ordered.entries()) {
      applyMigrations(db, ordered.slice(0, index + 1));
      const after = schemaOf(db);
      for (const [table, columns] of before) {
        const now = after.get(table);
        if (now === undefined) {
          found.push(`${migration.name} removes the table ${table}`);
          continue;
        }
        for (const column of columns.keys()) if (!now.has(column)) found.push(`${migration.name} removes the column ${table}.${column}`);
        for (const [column, { optional }] of now) if (!columns.has(column) && !optional) found.push(`${migration.name} adds the required column ${table}.${column}`);
      }
      before = after;
    }
  } finally {
    db.close();
  }
  return found;
};

describe("project database migration rules", () => {
  it("no migration renames or drops a table or a column, and every column added to an existing table is optional, so every later version still reads a saved row", () => {
    expect(breakingChanges(MIGRATIONS)).toEqual([]);
  });

  it("the rule check catches a renamed table, a dropped column and a required column", () => {
    const first: Migration = { id: 1, name: "first", up: (db) => db.exec("CREATE TABLE a (id INTEGER PRIMARY KEY, label TEXT, kept TEXT); CREATE TABLE b (id INTEGER PRIMARY KEY)") };
    expect(
      breakingChanges([
        first,
        { id: 2, name: "rename", up: (db) => db.exec("ALTER TABLE b RENAME TO c") },
        { id: 3, name: "drop", up: (db) => db.exec("ALTER TABLE a DROP COLUMN label") },
        { id: 4, name: "optional", up: (db) => db.exec("ALTER TABLE a ADD COLUMN note TEXT; ALTER TABLE a ADD COLUMN size INTEGER NOT NULL DEFAULT 0") },
        { id: 5, name: "required", up: (db) => db.exec("CREATE TABLE a2 (id INTEGER PRIMARY KEY, kept TEXT, note TEXT, size INTEGER NOT NULL DEFAULT 0, owner TEXT NOT NULL); DROP TABLE a; ALTER TABLE a2 RENAME TO a") },
      ]),
    ).toEqual(["rename removes the table b", "drop removes the column a.label", "required adds the required column a.owner"]);
  });

  it("only ProjectDatabase and the legacy import it runs open a SQLite file", async () => {
    const source = fileURLToPath(new URL("../src", import.meta.url));
    const files = (await readdir(source, { recursive: true })).filter((name) => name.endsWith(".ts"));
    const opening: string[] = [];
    for (const name of files) {
      const text = await readFile(join(source, name), "utf8");
      if (/^import (?!type\b)[^;]*from "node:sqlite"/m.test(text) || /require\(["']node:sqlite["']\)/.test(text)) opening.push(relative(source, join(source, name)));
    }
    expect(opening.sort()).toEqual(["legacy/importer.ts", "projectDatabase.ts"]);
  });
});
