import { placeResults, textBoxTextWidth } from "@unframed/domain";
import { createShapeId, type Editor, type TLShape, type TLTextShape } from "tldraw";
import { pageBox } from "./facts.ts";
import { textBoxOf } from "../canvas/shapes/textBox.tsx";

export const copyAsPrompt = (editor: Editor, shape: TLShape): void => {
  if (shape.type !== "text") return;
  const anchor = pageBox(editor, shape.id);
  if (!anchor) return;
  const obstacles = editor.getCurrentPageShapes().flatMap((each) => pageBox(editor, each.id) ?? []);
  const [at] = placeResults(anchor, [{ w: anchor.w, h: anchor.h }], obstacles);
  const { props } = shape as TLTextShape;
  const boxed = textBoxOf(shape as TLTextShape) !== undefined;
  const sized = boxed || (shape.meta as { sized?: unknown }).sized === true;
  editor.createShape<TLTextShape>({
    id: createShapeId(),
    type: "text",
    x: at!.x,
    y: at!.y,
    props: { richText: props.richText, w: boxed ? textBoxTextWidth(props.w) : props.w, size: props.size, font: props.font, textAlign: props.textAlign, color: props.color, scale: props.scale, autoSize: false },
    meta: sized ? { sized: true } : {},
  });
};
