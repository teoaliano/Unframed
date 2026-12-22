import { META_REF_TYPES, nextRef, readRef, type CanvasRecordLike } from "@unframed/domain";
import { DefaultFontStyle, DefaultSizeStyle, DefaultTextAlignStyle, type Editor, type TLShape } from "tldraw";


export class RefMinter {
  private recent: CanvasRecordLike[] = [];
  private clearing = false;
  private readonly editor: Editor;

  constructor(editor: Editor) {
    this.editor = editor;
  }

  mint(): string {
    const ref = nextRef([...this.editor.store.allRecords(), ...this.recent]);
    this.recent.push({ typeName: "shape", type: "text", meta: { ref } });
    if (!this.clearing) {
      this.clearing = true;
      queueMicrotask(() => {
        this.recent = [];
        this.clearing = false;
      });
    }
    return ref;
  }
}

const heldBy = (editor: Editor, ref: string, except: string): boolean =>
  editor.getCurrentPageShapes().some((other) => other.id !== except && readRef(other) === ref);

export const installRefMinting = (editor: Editor, minter: RefMinter): (() => void) =>
  editor.sideEffects.registerBeforeCreateHandler("shape", (shape: TLShape, source) => {
    if (source !== "user") return shape;
    if (shape.type === "frame") {
      const props = shape.props as { name: string };
      return props.name === "" || heldBy(editor, props.name, shape.id)
        ? ({ ...shape, props: { ...props, name: minter.mint() } } as TLShape)
        : shape;
    }
    if (!META_REF_TYPES.has(shape.type)) return shape;
    const withDefaults = shape.type === "text" ? promptDefaults(editor, shape) : shape;
    const meta = withDefaults.meta as { ref?: unknown };
    if (typeof meta.ref === "string" && !heldBy(editor, meta.ref, shape.id)) return withDefaults;
    return { ...withDefaults, meta: { ...withDefaults.meta, ref: minter.mint() } } as TLShape;
  });

const promptDefaults = (editor: Editor, shape: TLShape): TLShape => {
  const chosen = editor.getInstanceState().stylesForNextShape;
  const props = shape.props as Record<string, unknown>;
  return {
    ...shape,
    props: {
      ...props,
      autoSize: false,
      ...(chosen[DefaultFontStyle.id] === undefined ? { font: "sans" } : {}),
      ...(chosen[DefaultSizeStyle.id] === undefined ? { size: "s" } : {}),
      ...(chosen[DefaultTextAlignStyle.id] === undefined ? { textAlign: "start" } : {}),
    },
  } as TLShape;
};
