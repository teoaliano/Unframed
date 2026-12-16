import { describe, expect, it } from "vitest";
import type { ChatActivity } from "../src/index.ts";
import { checkpointMessage, checkpointRef, codeCheckpointOf, CODE_CHANGED, CODE_ROLLED_BACK, instanceCheckpointRefs, parseNameStatus, rollBackSentence, skippedOf } from "../src/index.ts";

const activity = (kind: string, turnId: string, payload: unknown): ChatActivity => ({ id: `${kind}:${turnId}`, tone: "info", kind, summary: kind, payload, turnId, sequence: 1, createdAt: "2026-12-16T00:00:00.000Z" });

describe("an Instance's checkpoints", () => {
  it("names one ref per Instance, chat and turn under refs/unframed, escaping what a ref name cannot hold", () => {
    expect(checkpointRef("a1b2c3d4", "chat-1234", 3)).toBe("refs/unframed/checkpoints/a1b2c3d4/chat-1234/3");
    expect(checkpointRef("a1b2c3d4", "chat/../x y", 1)).toBe("refs/unframed/checkpoints/a1b2c3d4/chat_2f__2e__2e__2f_x_20_y/1");
    expect(checkpointRef("a1b2c3d4", "a_b", 1)).not.toBe(checkpointRef("a1b2c3d4", "a/b", 1));
    expect(checkpointRef("a1b2c3d4", "chat", 2).startsWith(instanceCheckpointRefs("a1b2c3d4"))).toBe(true);
  });

  it("records the files a checkpoint left out in its message and reads them back", () => {
    expect(checkpointMessage([])).toBe("Unframed checkpoint");
    const message = checkpointMessage(["big.mov", 'odd "name".bin']);
    expect(skippedOf(message)).toEqual(["big.mov", 'odd "name".bin']);
    expect(skippedOf("Unframed checkpoint\n\nSkipped: not json")).toEqual([]);
  });

  it("reads -z name-status into added, modified and deleted files sorted by path", () => {
    expect(parseNameStatus("M\0src/b.ts\0A\0src/a b.ts\0D\0old.txt\0T\0link\0")).toEqual([
      { path: "link", change: "modified" },
      { path: "old.txt", change: "deleted" },
      { path: "src/a b.ts", change: "added" },
      { path: "src/b.ts", change: "modified" },
    ]);
    expect(parseNameStatus("")).toEqual([]);
  });

  it("names the files a roll back changes, up to six, then counts the rest", () => {
    expect(rollBackSentence([])).toBe("The code already matches how it was before this turn.");
    expect(rollBackSentence([{ path: "a.ts", change: "modified" }])).toBe("Restore the code to how it was before this turn. This changes a.ts, and drops any later edit to it.");
    expect(rollBackSentence([{ path: "a.ts", change: "modified" }, { path: "b.ts", change: "added" }])).toContain("This changes a.ts and b.ts, and drops any later edit to them.");
    const many = Array.from({ length: 8 }, (_, index) => ({ path: `f${index}.ts`, change: "modified" as const }));
    expect(rollBackSentence(many)).toContain("This changes f0.ts, f1.ts, f2.ts, f3.ts, f4.ts, f5.ts and 2 more files,");
    expect(rollBackSentence(many.slice(0, 7))).toContain("f5.ts and 1 more file,");
  });

  it("reads a turn's code changes and whether they were rolled back from its activities", () => {
    const files = [{ path: "src/App.tsx", change: "modified" }, { path: "junk", change: "renamed" }];
    const activities = [activity(CODE_CHANGED, "t1", { instance: "i1", files, count: 3 }), activity(CODE_CHANGED, "t2", { instance: "i1", files: [] })];
    expect(codeCheckpointOf(activities, "t1")).toEqual({ instance: "i1", files: [{ path: "src/App.tsx", change: "modified" }], count: 3, rolledBack: false });
    expect(codeCheckpointOf(activities, "t3")).toBeUndefined();
    expect(codeCheckpointOf([activity(CODE_CHANGED, "t1", {})], "t1")).toBeUndefined();
    expect(codeCheckpointOf([...activities, activity(CODE_ROLLED_BACK, "t1", { files })], "t1")?.rolledBack).toBe(true);
    expect(codeCheckpointOf([...activities, activity(CODE_ROLLED_BACK, "t1", { files })], "t2")?.rolledBack).toBe(false);
  });
});
