import { describe, expect, it } from "vitest";
import type { ChatActivity } from "../src/index.ts";
import { checkpointMessage, checkpointRef, codeCheckpointOf, cutPath, PATH_ELLIPSIS, CODE_CHANGED, CODE_ROLLED_BACK, checkpointStorePath, emptyFoldersOf, instanceCheckpointRefs, keptCheckpointRefs, parseRawDiff, rollableFiles, rollBackSummary, skippedOf, type Chat } from "../src/index.ts";

const activity = (kind: string, turnId: string, payload: unknown): ChatActivity => ({ id: `${kind}:${turnId}`, tone: "info", kind, summary: kind, payload, turnId, sequence: 1, createdAt: "2026-12-16T00:00:00.000Z" });

describe("an Instance's checkpoints", () => {
  it("names one ref per Instance, chat and turn under refs/unframed, escaping what a ref name cannot hold", () => {
    expect(checkpointRef("a1b2c3d4", "chat-1234", 3)).toBe("refs/unframed/checkpoints/a1b2c3d4/chat-1234/3");
    expect(checkpointRef("a1b2c3d4", "chat/../x y", 1)).toBe("refs/unframed/checkpoints/a1b2c3d4/chat_2f__2e__2e__2f_x_20_y/1");
    expect(checkpointRef("a1b2c3d4", "a_b", 1)).not.toBe(checkpointRef("a1b2c3d4", "a/b", 1));
    expect(checkpointRef("a1b2c3d4", "chat", 2).startsWith(instanceCheckpointRefs("a1b2c3d4"))).toBe(true);
  });

  it("keeps each Instance's checkpoints in its own store under the data folder, outside the person's repository", () => {
    expect(checkpointStorePath("/data/", "my-app", "a1b2c3d4")).toBe("/data/checkpoints/my-app/a1b2c3d4.git");
    expect(checkpointStorePath("/data", "my-app", "../x")).toBe("/data/checkpoints/my-app/_2e__2e__2f_x.git");
  });

  it("records the files a checkpoint left out and the empty folders it saw in its message and reads them back", () => {
    expect(checkpointMessage([])).toBe("Unframed checkpoint");
    const message = checkpointMessage(["big.mov", 'odd "name".bin'], ["uploads", "tmp/cache"]);
    expect(skippedOf(message)).toEqual(["big.mov", 'odd "name".bin']);
    expect(emptyFoldersOf(message)).toEqual(["uploads", "tmp/cache"]);
    expect(emptyFoldersOf(checkpointMessage(["big.mov"]))).toEqual([]);
    expect(skippedOf("Unframed checkpoint\n\nSkipped: not json")).toEqual([]);
  });

  it("reads a -z raw diff into added, modified and deleted files sorted by path, marking nested repositories", () => {
    const zero = "0".repeat(40);
    const sha = "a".repeat(40);
    const raw = [
      `:100644 100644 ${sha} ${sha} M`, "src/b.ts",
      `:000000 100644 ${zero} ${sha} A`, "src/a b.ts",
      `:100644 000000 ${sha} ${zero} D`, "old.txt",
      `:100644 120000 ${sha} ${sha} T`, "link",
      `:000000 160000 ${zero} ${sha} A`, "vendor/lib",
      "",
    ].join("\0");
    expect(parseRawDiff(raw)).toEqual([
      { path: "link", change: "modified" },
      { path: "old.txt", change: "deleted" },
      { path: "src/a b.ts", change: "added" },
      { path: "src/b.ts", change: "modified" },
      { path: "vendor/lib", change: "added", repository: true },
    ]);
    expect(parseRawDiff("")).toEqual([]);
    expect(rollableFiles(parseRawDiff(raw)).map((file) => file.path)).toEqual(["link", "old.txt", "src/a b.ts", "src/b.ts"]);
  });

  it("leads into the full list of files a roll back changes, one per line", () => {
    expect(rollBackSummary([])).toEqual({ lead: "The code already matches how it was before this turn.", files: [], kept: "" });
    expect(rollBackSummary([{ path: "a.ts", change: "modified" }])).toEqual({
      lead: "Restore the code to how it was before this turn. This changes this file and drops any later edit to it:",
      files: ["a.ts"],
      kept: "",
    });
    const many = Array.from({ length: 8 }, (_, index) => ({ path: `f${index}.ts`, change: "modified" as const }));
    expect(rollBackSummary(many)).toEqual({
      lead: "Restore the code to how it was before this turn. This changes these 8 files and drops any later edit to them:",
      files: many.map((file) => file.path),
      kept: "",
    });
  });

  it("names the nested repositories a roll back leaves alone", () => {
    const lib = { path: "vendor/lib", change: "added" as const, repository: true };
    expect(rollBackSummary([lib])).toEqual({ lead: "Unframed leaves vendor/lib as it is, because it is a separate git repository.", files: [], kept: "" });
    expect(rollBackSummary([{ path: "a.ts", change: "modified" }, lib])).toEqual({
      lead: "Restore the code to how it was before this turn. This changes this file and drops any later edit to it:",
      files: ["a.ts"],
      kept: "Unframed leaves vendor/lib as it is, because it is a separate git repository.",
    });
    expect(rollBackSummary([lib, { ...lib, path: "vendor/two" }]).lead).toBe("Unframed leaves vendor/lib and vendor/two as they are, because they are separate git repositories.");
    const unwrapped = [{ path: "vendor/lib", change: "deleted" as const, repository: true }, { path: "vendor/lib/lib.js", change: "added" as const }, { path: "vendor/library.js", change: "added" as const }];
    expect(rollableFiles(unwrapped)).toEqual([{ path: "vendor/library.js", change: "added" }]);
    expect(rollBackSummary(unwrapped)).toEqual({
      lead: "Restore the code to how it was before this turn. This changes this file and drops any later edit to it:",
      files: ["vendor/library.js"],
      kept: "Unframed leaves vendor/lib as it is, because it is a separate git repository.",
    });
  });

  it("reads a turn's code changes and whether they were rolled back from its activities", () => {
    const files = [{ path: "src/App.tsx", change: "modified" }, { path: "junk", change: "renamed" }];
    const activities = [activity(CODE_CHANGED, "t1", { instance: "i1", files, count: 3 }), activity(CODE_CHANGED, "t2", { instance: "i1", files: [] })];
    expect(codeCheckpointOf(activities, "t1")).toEqual({ instance: "i1", files: [{ path: "src/App.tsx", change: "modified" }], count: 3, rolledBack: false });
    expect(codeCheckpointOf(activities, "t3")).toBeUndefined();
    expect(codeCheckpointOf([activity(CODE_CHANGED, "t1", {})], "t1")).toBeUndefined();
    expect(codeCheckpointOf([...activities, activity(CODE_ROLLED_BACK, "t1", { files })], "t1")?.rolledBack).toBe(true);
    expect(codeCheckpointOf([...activities, activity(CODE_ROLLED_BACK, "t1", { files })], "t2")?.rolledBack).toBe(false);
    expect(codeCheckpointOf([activity(CODE_CHANGED, "t1", { instance: "i1", files: [{ path: "vendor/lib", change: "added", repository: true }] })], "t1")?.files).toEqual([{ path: "vendor/lib", change: "added", repository: true }]);
  });

  it("keeps the checkpoints of turns a chat still lists with code changes, and none of a deleted chat", () => {
    const chat = (id: string, turns: string[], activities: ChatActivity[], deletedAt: string | null = null) =>
      ({ id, deletedAt, turns: turns.map((turnId, index) => ({ turnId, turnCount: index + 1 })), activities }) as unknown as Chat;
    const kept = keptCheckpointRefs([
      chat("c1", ["t1", "t2", "t3"], [activity(CODE_CHANGED, "t1", { instance: "i1" }), activity(CODE_CHANGED, "t3", { instance: "i2" }), activity(CODE_CHANGED, "gone", { instance: "i1" }), activity(CODE_ROLLED_BACK, "t2", {})]),
      chat("c2", ["u1"], [activity(CODE_CHANGED, "u1", { instance: "i1" })], "2026-12-17T00:00:00.000Z"),
    ]);
    expect(kept).toEqual([checkpointRef("i1", "c1", 1), checkpointRef("i2", "c1", 3)]);
  });

  it("cuts a path that does not fit by whole folders from its start, keeping the file name", () => {
    const measure = (text: string) => text.length;
    const path = "src/components/pricing/Tier.tsx";
    expect(cutPath(path, path.length, measure)).toEqual({ hidden: "", folder: "src/components/pricing/", name: "Tier.tsx" });
    expect(cutPath(path, path.length - 1, measure)).toEqual({ hidden: "src/", folder: "components/pricing/", name: "Tier.tsx" });
    expect(cutPath(path, PATH_ELLIPSIS.length + "pricing/Tier.tsx".length, measure)).toEqual({ hidden: "src/components/", folder: "pricing/", name: "Tier.tsx" });
    expect(cutPath(path, 4, measure)).toEqual({ hidden: "src/components/pricing/", folder: "", name: "Tier.tsx" });
    expect(cutPath("README.md", 2, measure)).toEqual({ hidden: "", folder: "", name: "README.md" });
  });
});
