import type { ResultRecipe } from "@unframed/contracts";
import { composeSelection } from "@unframed/domain";
import type { Editor } from "tldraw";
import { canvasShapes } from "./facts.ts";
import type { RunSource } from "./mediumRegistry.ts";

export const IMPORTED_RECIPE_NOTE = "Imported from the old app. It sent:";

export const liveSource = (editor: Editor, shapeId: string, recipe: ResultRecipe, instruction: string): Extract<RunSource, { kind: "selection" }> => {
  const shapes = canvasShapes(editor);
  const present = new Set(shapes.map((shape) => shape.id));
  const selected = recipe.sources.filter((id) => present.has(id));
  const composition = composeSelection({ shapes, selected, instruction, medium: recipe.medium });
  return { kind: "selection", composition, selected, shapes, instruction, answersFor: shapeId };
};
