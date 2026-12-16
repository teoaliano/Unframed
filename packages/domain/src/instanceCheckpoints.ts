import type { CodeChange } from "@unframed/contracts";
import type { ChatActivity } from "./agent/chatModel.ts";

export const CHECKPOINT_REFS = "refs/unframed/checkpoints";

export const CHECKPOINT_FILE_LIMIT = 5 * 1024 * 1024;

export const CODE_CHANGED = "code.changed";

export const CODE_ROLLED_BACK = "code.rolled-back";

export const CODE_FILES_KEPT = 200;

export const CHECKPOINT_GONE = "That checkpoint is gone. Unframed keeps one for each turn that changed the code of an Instance that still exists.";

const refPart = (value: string): string => value.replace(/[^A-Za-z0-9-]/g, (char) => `_${char.codePointAt(0)!.toString(16)}_`);

export const instanceCheckpointRefs = (instance: string): string => `${CHECKPOINT_REFS}/${refPart(instance)}/`;

export const checkpointRef = (instance: string, chatId: string, turn: number): string => `${instanceCheckpointRefs(instance)}${refPart(chatId)}/${Math.trunc(turn)}`;

const SKIPPED = "Skipped: ";

export const checkpointMessage = (skipped: ReadonlyArray<string>): string =>
  ["Unframed checkpoint", ...(skipped.length === 0 ? [] : ["", ...skipped.map((path) => `${SKIPPED}${JSON.stringify(path)}`)])].join("\n");

export const skippedOf = (message: string): string[] =>
  message.split("\n").flatMap((line) => {
    if (!line.startsWith(SKIPPED)) return [];
    try {
      const path: unknown = JSON.parse(line.slice(SKIPPED.length));
      return typeof path === "string" ? [path] : [];
    } catch {
      return [];
    }
  });

const CHANGE_OF: Readonly<Record<string, CodeChange["change"]>> = { A: "added", D: "deleted", M: "modified", T: "modified" };

export const parseNameStatus = (output: string): CodeChange[] => {
  const parts = output.split("\0");
  const changes: CodeChange[] = [];
  for (let index = 0; index + 1 < parts.length; index += 2) {
    const change = CHANGE_OF[parts[index]!.trim().charAt(0)];
    const path = parts[index + 1]!;
    if (change !== undefined && path !== "") changes.push({ path, change });
  }
  return changes.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
};

const NAMED = 6;

const joined = (names: ReadonlyArray<string>): string => (names.length <= 1 ? (names[0] ?? "") : `${names.slice(0, -1).join(", ")} and ${names.at(-1)}`);

export const rollBackSentence = (files: ReadonlyArray<CodeChange>): string => {
  if (files.length === 0) return "The code already matches how it was before this turn.";
  const shown = files.slice(0, NAMED).map((file) => file.path);
  const rest = files.length - shown.length;
  const names = rest === 0 ? joined(shown) : `${shown.join(", ")} and ${rest} more ${rest === 1 ? "file" : "files"}`;
  return `Restore the code to how it was before this turn. This changes ${names}, and drops any later edit to ${files.length === 1 ? "it" : "them"}.`;
};

export interface CodeCheckpoint {
  readonly instance: string;
  readonly files: ReadonlyArray<CodeChange>;
  readonly count: number;
  readonly rolledBack: boolean;
}

const asChanges = (value: unknown): CodeChange[] =>
  Array.isArray(value)
    ? value.flatMap((item) => {
        const file = item as { path?: unknown; change?: unknown };
        return typeof file.path === "string" && (file.change === "added" || file.change === "modified" || file.change === "deleted") ? [{ path: file.path, change: file.change }] : [];
      })
    : [];

export const codeCheckpointOf = (activities: ReadonlyArray<ChatActivity>, turnId: string): CodeCheckpoint | undefined => {
  const changed = activities.find((activity) => activity.kind === CODE_CHANGED && activity.turnId === turnId);
  if (changed === undefined) return undefined;
  const payload = changed.payload as { instance?: unknown; files?: unknown; count?: unknown };
  if (typeof payload.instance !== "string") return undefined;
  const files = asChanges(payload.files);
  return {
    instance: payload.instance,
    files,
    count: typeof payload.count === "number" ? payload.count : files.length,
    rolledBack: activities.some((activity) => activity.kind === CODE_ROLLED_BACK && activity.turnId === turnId),
  };
};
