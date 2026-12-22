import { unframedMetaOf } from "@unframed/contracts";
import { readGroupRecipe, recipeGroupOf, type GroupRecipe } from "@unframed/domain";
import type { Editor, TLShape, TLShapeId } from "tldraw";
import { toolbarShape } from "../generate/facts.ts";

export const groupRecipeOf = (shape: TLShape | undefined): GroupRecipe | undefined =>
  shape?.type === "frame" ? readGroupRecipe(unframedMetaOf(shape).recipe) : undefined;

export const setGroupRecipe = (editor: Editor, id: TLShapeId, recipe: GroupRecipe | undefined): void => {
  const shape = editor.getShape(id);
  if (shape?.type !== "frame") return;
  const { recipe: _old, ...rest } = unframedMetaOf(shape);
  const unframed = recipe ? { ...rest, recipe } : rest;
  editor.markHistoryStoppingPoint(recipe ? "save recipe" : "clear recipe");
  editor.updateShape({ id, type: "frame", meta: { unframed: Object.keys(unframed).length > 0 ? unframed : undefined } } as never);
};

export const appliedRecipe = (editor: Editor): { readonly group: TLShape; readonly recipe: GroupRecipe } | undefined => {
  const selected = editor.getSelectedShapes();
  const found = recipeGroupOf(selected.map((shape) => toolbarShape(editor, shape)));
  const group = found ? editor.getShape(found.id as TLShapeId) : undefined;
  const recipe = groupRecipeOf(group);
  return group && recipe ? { group, recipe } : undefined;
};
