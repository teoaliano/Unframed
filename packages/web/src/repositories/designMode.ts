import type { SourceEdit } from "@unframed/contracts";
import type { DraftChange } from "@unframed/domain";
import type { SessionStep } from "../artifacts/editor/editSession.ts";
import type { ScreenEditHooks } from "./ScreenView.tsx";
import { projectAtom } from "./projectAtom.ts";

export interface DesignEntry {
  readonly screen: string;
  readonly at: { readonly x: number; readonly y: number } | undefined;
}

export interface DesignHooks {
  readonly screen: string;
  readonly edit: ScreenEditHooks;
}

export const designDraftsOf = projectAtom<number>("design drafts", 0);

export const designOf = projectAtom<DesignEntry | undefined>("design mode", undefined);

export const designHooksOf = projectAtom<DesignHooks | undefined>("design hooks", undefined);

export const enterDesign = (project: string, screen: string, at?: { readonly x: number; readonly y: number }): void => {
  const current = designOf(project).get();
  if (current?.screen === screen) return;
  designOf(project).set({ screen, at });
};

export const leaveDesign = (project: string): void => {
  if (designOf(project).get() !== undefined) designOf(project).set(undefined);
};

export const designScreen = (project: string): string | undefined => designOf(project).get()?.screen;

export interface KeptDrafts {
  readonly steps: readonly SessionStep[];
  readonly drafts: ReadonlyMap<SourceEdit, DraftChange>;
  readonly count: number;
}

export const keptDraftsOf = projectAtom<ReadonlyMap<string, KeptDrafts>>("kept design drafts", new Map());

export const keepDrafts = (project: string, screen: string, drafts: KeptDrafts | undefined): void => {
  const store = keptDraftsOf(project);
  const current = store.get();
  if (drafts === undefined && !current.has(screen)) return;
  const next = new Map(current);
  if (drafts === undefined || drafts.steps.length === 0) next.delete(screen);
  else next.set(screen, drafts);
  store.set(next);
};
