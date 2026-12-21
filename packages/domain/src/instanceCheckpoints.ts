import type { CodeChange } from "@unframed/contracts";
import type { Chat, ChatActivity } from "./agent/chatModel.ts";

export const CHECKPOINT_REFS = "refs/unframed/checkpoints";

export const CHECKPOINT_FILE_LIMIT = 5 * 1024 * 1024;

export const CODE_CHANGED = "code.changed";

export const CODE_ROLLED_BACK = "code.rolled-back";

export const CODE_FILES_KEPT = 200;

export const CHECKPOINT_GONE = "That checkpoint is gone. Unframed keeps one for each turn that changed the code of an Instance that still exists.";

const refPart = (value: string): string => value.replace(/[^A-Za-z0-9-]/g, (char) => `_${char.codePointAt(0)!.toString(16)}_`);

export const checkpointStorePath = (dataDir: string, repository: string, instance: string): string => `${dataDir.replace(/[\\/]+$/, "")}/checkpoints/${repository}/${refPart(instance)}.git`;

export const instanceCheckpointRefs = (instance: string): string => `${CHECKPOINT_REFS}/${refPart(instance)}/`;

export const checkpointRef = (instance: string, chatId: string, turn: number): string => `${instanceCheckpointRefs(instance)}${refPart(chatId)}/${Math.trunc(turn)}`;

const SKIPPED = "Skipped: ";

const EMPTY = "Empty: ";

export const checkpointMessage = (skipped: ReadonlyArray<string>, empty: ReadonlyArray<string> = []): string => {
  const lines = [...skipped.map((path) => `${SKIPPED}${JSON.stringify(path)}`), ...empty.map((path) => `${EMPTY}${JSON.stringify(path)}`)];
  return ["Unframed checkpoint", ...(lines.length === 0 ? [] : ["", ...lines])].join("\n");
};

const listed = (message: string, prefix: string): string[] =>
  message.split("\n").flatMap((line) => {
    if (!line.startsWith(prefix)) return [];
    try {
      const path: unknown = JSON.parse(line.slice(prefix.length));
      return typeof path === "string" ? [path] : [];
    } catch {
      return [];
    }
  });

export const skippedOf = (message: string): string[] => listed(message, SKIPPED);

export const emptyFoldersOf = (message: string): string[] => listed(message, EMPTY);

const CHANGE_OF: Readonly<Record<string, CodeChange["change"]>> = { A: "added", D: "deleted", M: "modified", T: "modified" };

const GITLINK = "160000";

const byPath = (a: CodeChange, b: CodeChange): number => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0);

export const parseRawDiff = (output: string): CodeChange[] => {
  const parts = output.split("\0");
  const changes: CodeChange[] = [];
  for (let index = 0; index + 1 < parts.length; index += 2) {
    const [from, to, , , status] = parts[index]!.replace(/^:/, "").trim().split(/\s+/);
    const change = CHANGE_OF[(status ?? "").charAt(0)];
    const path = parts[index + 1]!;
    if (change === undefined || path === "") continue;
    changes.push(from === GITLINK || to === GITLINK ? { path, change, repository: true } : { path, change });
  }
  return changes.sort(byPath);
};

export const rollableFiles = (files: ReadonlyArray<CodeChange>): CodeChange[] => {
  const repositories = files.filter((file) => file.repository === true).map((file) => `${file.path}/`);
  return files.filter((file) => file.repository !== true && !repositories.some((folder) => file.path.startsWith(folder)));
};

const NAMED = 6;

const joined = (names: ReadonlyArray<string>): string => (names.length <= 1 ? (names[0] ?? "") : `${names.slice(0, -1).join(", ")} and ${names.at(-1)}`);

const keptSentence = (repositories: ReadonlyArray<CodeChange>): string => {
  const shown = repositories.slice(0, NAMED).map((file) => file.path);
  const rest = repositories.length - shown.length;
  const names = rest === 0 ? joined(shown) : `${shown.join(", ")} and ${rest} more`;
  return repositories.length === 1
    ? `Unframed leaves ${names} as it is, because it is a separate git repository.`
    : `Unframed leaves ${names} as they are, because they are separate git repositories.`;
};

export const ROLL_BACK_LEAD = "Restore the code to how it was before this turn.";

export interface RollBackSummary {
  readonly lead: string;
  readonly files: ReadonlyArray<string>;
  readonly kept: string;
}

export const rollBackSummary = (all: ReadonlyArray<CodeChange>): RollBackSummary => {
  const files = rollableFiles(all).map((file) => file.path);
  const repositories = all.filter((file) => file.repository === true);
  const kept = repositories.length === 0 ? "" : keptSentence(repositories);
  if (files.length === 0) return { lead: kept === "" ? "The code already matches how it was before this turn." : kept, files, kept: "" };
  const which = files.length === 1 ? "this file and drops any later edit to it" : `these ${files.length} files and drops any later edit to them`;
  return { lead: `${ROLL_BACK_LEAD} This changes ${which}:`, files, kept };
};

export const PATH_ELLIPSIS = "…/";

export interface PathCut {
  readonly hidden: string;
  readonly folder: string;
  readonly name: string;
}

export const cutPath = (path: string, width: number, measure: (text: string) => number): PathCut => {
  const folder = path.slice(0, path.lastIndexOf("/") + 1);
  const name = path.slice(folder.length);
  if (folder === "" || measure(path) <= width) return { hidden: "", folder, name };
  const room = width - measure(PATH_ELLIPSIS) - measure(name);
  const segments = folder.slice(0, -1).split("/").map((segment) => `${segment}/`);
  for (let kept = segments.length - 1; kept > 0; kept--) {
    const shown = segments.slice(-kept).join("");
    if (measure(shown) <= room) return { hidden: segments.slice(0, -kept).join(""), folder: shown, name };
  }
  return { hidden: folder, folder: "", name };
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
        const file = item as { path?: unknown; change?: unknown; repository?: unknown };
        if (typeof file.path !== "string" || (file.change !== "added" && file.change !== "modified" && file.change !== "deleted")) return [];
        return [file.repository === true ? { path: file.path, change: file.change, repository: true } : { path: file.path, change: file.change }];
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

export const keptCheckpointRefs = (chats: Iterable<Chat>): string[] => {
  const kept: string[] = [];
  for (const chat of chats) {
    if (chat.deletedAt !== null) continue;
    const turns = new Map(chat.turns.map((turn) => [turn.turnId, turn.turnCount]));
    for (const activity of chat.activities) {
      if (activity.kind !== CODE_CHANGED || activity.turnId === null) continue;
      const turnCount = turns.get(activity.turnId);
      const instance = (activity.payload as { instance?: unknown }).instance;
      if (turnCount !== undefined && typeof instance === "string") kept.push(checkpointRef(instance, chat.id, turnCount));
    }
  }
  return kept;
};
