import type { Medium, ModelEntry } from "@unframed/contracts";
import { atom, type Atom, type Editor } from "tldraw";
import type { TrayProps } from "./mediumRegistry.ts";

export interface TrayView {
  readonly medium: Medium;
  readonly props: TrayProps;
  readonly entry: ModelEntry | undefined;
}

const views = new WeakMap<Editor, Atom<TrayView | undefined>>();

export const trayView = (editor: Editor): Atom<TrayView | undefined> => {
  let view = views.get(editor);
  if (!view) {
    view = atom<TrayView | undefined>("tray view", undefined);
    views.set(editor, view);
  }
  return view;
};
