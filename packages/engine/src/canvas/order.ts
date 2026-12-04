import type { TLRecord, TLShape } from "@tldraw/tlschema";
import { getIndexBetween, type IndexKey } from "@tldraw/utils";

const compare = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

export const orderCollisions = (records: Iterable<TLRecord>, changed?: ReadonlyArray<string>): TLShape[] => {
  const rank = new Map((changed ?? []).map((id, at) => [id, at]));
  const movable = (shape: TLShape) => changed === undefined || rank.has(shape.id);
  const shapes: TLShape[] = [];
  for (const record of records) if (record.typeName === "shape") shapes.push(record);
  const parents = changed === undefined ? undefined : new Set(shapes.filter(movable).map((shape) => shape.parentId as string));
  const siblings = new Map<string, TLShape[]>();
  for (const shape of shapes) {
    if (parents !== undefined && !parents.has(shape.parentId)) continue;
    const group = siblings.get(shape.parentId);
    if (group) group.push(shape);
    else siblings.set(shape.parentId, [shape]);
  }
  const repaired: TLShape[] = [];
  for (const group of siblings.values()) {
    group.sort((a, b) => compare(a.index, b.index) || (rank.get(a.id) ?? -1) - (rank.get(b.id) ?? -1) || compare(a.id, b.id));
    let last: IndexKey | null = null;
    group.forEach((shape, at) => {
      if (last === null || shape.index > last) {
        last = shape.index;
        return;
      }
      if (!movable(shape)) return;
      const floor: IndexKey = last;
      const above = group.slice(at + 1).find((other) => other.index > floor)?.index ?? null;
      last = getIndexBetween(floor, above);
      repaired.push({ ...shape, index: last } as TLShape);
    });
  }
  return repaired;
};
