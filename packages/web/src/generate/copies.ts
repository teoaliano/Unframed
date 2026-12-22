import type { Editor, TLShape, TLShapeId } from "tldraw";
import { resultMetaOf, runMarkerOf, unframedMetaOf } from "@unframed/contracts";

export const installCopyStripping = (editor: Editor): (() => void) => {
  const deleted = new Set<TLShapeId>();
  const stopDelete = editor.sideEffects.registerAfterDeleteHandler("shape", (shape, source) => {
    if (source === "user") deleted.add(shape.id);
  });
  const stopCreate = editor.sideEffects.registerBeforeCreateHandler("shape", (shape: TLShape, source) => {
    if (source !== "user" || deleted.has(shape.id)) return shape;
    const unframed = unframedMetaOf(shape);
    const result = resultMetaOf(shape);
    const unfilled = result !== undefined && result.sidecar === null;
    if (!runMarkerOf(shape) && unframed.runError === undefined && !unfilled) return shape;
    const { run: _run, runError: _runError, result: _result, ...rest } = unframed;
    const kept = unfilled ? rest : { ...rest, ...(result ? { result } : {}) };
    const { unframed: _unframed, ...meta } = shape.meta as Record<string, unknown>;
    return { ...shape, meta: Object.keys(kept).length > 0 ? { ...meta, unframed: kept } : meta } as TLShape;
  });
  return () => {
    stopDelete();
    stopCreate();
  };
};
