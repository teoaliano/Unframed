import type { Editor, TLShapeId, TLTextShape } from "tldraw";
import type { PromptShapeUtil } from "./shapes/prompt.tsx";
import { TEXT_BOX_SIZE, textBoxHeightOfText, textBoxTextWidth, textBoxWidthOfPrompt } from "@unframed/domain";
import { textBoxOf } from "./shapes/textBox.tsx";

const textShapes = (editor: Editor, ids: ReadonlyArray<string>): TLTextShape[] =>
  ids.flatMap((id) => {
    const shape = editor.getShape(id as TLShapeId);
    return shape?.type === "text" ? [shape as TLTextShape] : [];
  });

const without = (meta: TLTextShape["meta"], key: string) => Object.fromEntries(Object.entries(meta).filter(([each]) => each !== key));

const replace = (editor: Editor, shape: TLTextShape, w: number, meta: TLTextShape["meta"]) =>
  editor.store.put([{ ...shape, props: { ...shape.props, w, autoSize: false }, meta }]);

export const convertToTextBox = (editor: Editor, ids: ReadonlyArray<string>): void => {
  const shapes = textShapes(editor, ids).filter((shape) => !textBoxOf(shape));
  if (shapes.length === 0) return;
  editor.markHistoryStoppingPoint("convert to text box");
  editor.run(() => {
    for (const shape of shapes) {
      const { width } = editor.getShapeUtil(shape).getGeometry(shape).bounds;
      const w = textBoxWidthOfPrompt(width / shape.props.scale);
      replace(editor, shape, w, { ...without(shape.meta, "sized"), box: { h: TEXT_BOX_SIZE.h } });
      const boxed = editor.getShape<TLTextShape>(shape.id)!;
      const { textHeight } = editor.getShapeUtil<PromptShapeUtil>("text").getMinDimensions(boxed);
      const h = textBoxHeightOfText(textHeight ?? 0);
      editor.updateShape<TLTextShape>({ id: shape.id, type: "text", meta: { ...boxed.meta, box: { h } } });
    }
  });
};

export const convertToPrompt = (editor: Editor, ids: ReadonlyArray<string>): void => {
  const shapes = textShapes(editor, ids).filter((shape) => textBoxOf(shape));
  if (shapes.length === 0) return;
  editor.markHistoryStoppingPoint("convert to prompt");
  editor.run(() => {
    for (const shape of shapes) {
      replace(editor, shape, textBoxTextWidth(shape.props.w), { ...without(shape.meta, "box"), sized: true });
    }
  });
};
