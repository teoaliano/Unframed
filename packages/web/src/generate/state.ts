import type { Medium, ResultRecipe } from "@unframed/contracts";
import { atom, type Atom, type Editor } from "tldraw";

export type ComposerMode = "bar" | "generate" | "agent";

export interface RecipeMode {
  readonly shapeId: string;
  readonly recipe: ResultRecipe;
  readonly selection: ReadonlyArray<string>;
}

export interface ComposerState {
  readonly mode: ComposerMode;
  readonly medium: Medium;
  readonly recipe?: RecipeMode | undefined;
}

const states = new WeakMap<Editor, Atom<ComposerState>>();

export const composerState = (editor: Editor): Atom<ComposerState> => {
  let state = states.get(editor);
  if (!state) {
    state = atom<ComposerState>("composer", { mode: "bar", medium: "image" });
    states.set(editor, state);
  }
  return state;
};

export const openComposer = (editor: Editor, mode: Exclude<ComposerMode, "bar">, recipe?: RecipeMode) =>
  composerState(editor).update((state) => ({ ...state, mode, recipe, ...(recipe ? { medium: recipe.recipe.medium } : {}) }));

export const closeComposer = (editor: Editor) => composerState(editor).update((state) => ({ ...state, mode: "bar", recipe: undefined }));

export const setMedium = (editor: Editor, medium: Medium) => composerState(editor).update((state) => ({ ...state, medium }));

export const leaveRecipeMode = (editor: Editor) => composerState(editor).update((state) => (state.recipe ? { ...state, recipe: undefined } : state));
