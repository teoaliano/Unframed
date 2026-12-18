import type { DatabaseSync } from "node:sqlite";

export const SYNC_TABLE_PREFIX = "tldraw_";

export const createSyncStorageTables = (db: DatabaseSync): void => {
  const p = SYNC_TABLE_PREFIX;
  db.exec(`
    CREATE TABLE ${p}documents (
      id TEXT PRIMARY KEY,
      state BLOB NOT NULL,
      lastChangedClock INTEGER NOT NULL
    );
    CREATE INDEX idx_${p}documents_lastChangedClock ON ${p}documents(lastChangedClock);
    CREATE TABLE ${p}tombstones (
      id TEXT PRIMARY KEY,
      clock INTEGER NOT NULL
    );
    CREATE INDEX idx_${p}tombstones_clock ON ${p}tombstones(clock);
    CREATE TABLE ${p}metadata (
      migrationVersion INTEGER NOT NULL,
      documentClock INTEGER NOT NULL,
      tombstoneHistoryStartsAtClock INTEGER NOT NULL,
      schema TEXT NOT NULL
    );
    INSERT INTO ${p}metadata (migrationVersion, documentClock, tombstoneHistoryStartsAtClock, schema) VALUES (3, 0, 0, '');
    CREATE TABLE ${p}objects (
      id TEXT PRIMARY KEY,
      state BLOB NOT NULL,
      lastChangedClock INTEGER NOT NULL
    );
    CREATE INDEX idx_${p}objects_lastChangedClock ON ${p}objects(lastChangedClock);
  `);
};

export const createCanvasChangesTable = (db: DatabaseSync): void => {
  db.exec(`
    CREATE TABLE canvas_changes (
      clock INTEGER PRIMARY KEY,
      origin_kind TEXT NOT NULL,
      origin_id TEXT NOT NULL,
      at TEXT NOT NULL,
      put TEXT NOT NULL,
      removed TEXT NOT NULL
    );
    CREATE INDEX idx_canvas_changes_origin ON canvas_changes(origin_kind, clock);
  `);
};
