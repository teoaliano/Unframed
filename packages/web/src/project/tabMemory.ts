import type { ChatDraft } from "../agent/store.ts";

const cameras = new Map<string, { readonly x: number; readonly y: number; readonly z: number }>();
const drafts = new Map<string, ReadonlyArray<readonly [string, ChatDraft]>>();

export const rememberCamera = (project: string, camera: { readonly x: number; readonly y: number; readonly z: number }): void => {
  cameras.set(project, { x: camera.x, y: camera.y, z: camera.z });
};

export const recalledCamera = (project: string): { readonly x: number; readonly y: number; readonly z: number } | undefined => cameras.get(project);

export const rememberDrafts = (project: string, entries: ReadonlyArray<readonly [string, ChatDraft]>): void => {
  if (entries.length === 0) drafts.delete(project);
  else drafts.set(project, entries);
};

export const takeDrafts = (project: string): ReadonlyArray<readonly [string, ChatDraft]> => {
  const kept = drafts.get(project) ?? [];
  drafts.delete(project);
  return kept;
};
