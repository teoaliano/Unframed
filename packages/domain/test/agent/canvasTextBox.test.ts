import { describe, expect, it } from "vitest";
import { ALL_FEATURES, canvasView, plainText, prepareBatch, storedShapeBoxes, type BatchContext, type CanvasRecord } from "../../src/index.ts";

const PAGE = "page:page";

const richText = (lines: string[]) => ({ type: "doc", content: lines.map((line) => ({ type: "paragraph", content: [{ type: "text", text: line }] })) });

const textShape = (id: string, meta: Record<string, unknown>, w = 320, lines = ["a fox"]): CanvasRecord => ({
  id: `shape:${id}`,
  typeName: "shape",
  type: "text",
  x: 40,
  y: 60,
  index: "a1",
  parentId: PAGE,
  props: { w, size: "s", scale: 1, richText: richText(lines) },
  meta,
});

const context = (records: CanvasRecord[]): BatchContext => {
  let n = 0;
  return {
    records: [{ id: PAGE, typeName: "page" }, ...records],
    file: () => undefined,
    newShapeId: () => `shape:fresh-${++n}`,
    newAssetId: () => `asset:fresh-${++n}`,
    indexAbove: () => `b${++n}`,
    pageId: PAGE,
    boxes: new Map(),
    features: ALL_FEATURES,
  };
};

const write = (ops: unknown[], records: CanvasRecord[] = []) => {
  const result = prepareBatch(ops, context(records));
  if (!result.ok) throw new Error(result.error);
  return (id: string) => result.put.find((record) => record.id === id)!;
};

const refusal = (ops: unknown[], records: CanvasRecord[] = []) => {
  const result = prepareBatch(ops, context(records));
  return result.ok ? undefined : result.error;
};

const read = (records: CanvasRecord[]) => {
  const all: CanvasRecord[] = [{ id: PAGE, typeName: "page" }, ...records];
  const view = canvasView({ records: all, boxes: storedShapeBoxes(all as never), recipes: new Map(), selection: [] });
  return new Map(view.shapes.map((entry) => [entry.id as string, entry]));
};

describe("text boxes for agents", () => {
  it("canvas_read reports a text box as a prompt with box true and the box's own size, and a bare prompt without box", () => {
    const shapes = read([textShape("spec", { ref: "spec", box: { h: 300 } }, 520, Array.from({ length: 60 }, (_, i) => `line ${i}`)), textShape("fox", { ref: "100" })]);
    expect(shapes.get("spec")).toMatchObject({ kind: "prompt", ref: "spec", box: true, w: 520, h: 300, text: expect.stringContaining("line 59") });
    expect(shapes.get("fox")).toMatchObject({ kind: "prompt", ref: "100" });
    expect(shapes.get("fox")).not.toHaveProperty("box");
  });

  it("creates a text box at 480 by 400, or at the size given, never below 200 by 160", () => {
    const get = write([
      { type: "create", id: "new:a", kind: "prompt", x: 0, y: 0, props: { text: "a brief", box: true } },
      { type: "create", id: "new:b", kind: "prompt", x: 0, y: 0, w: 640, h: 900, props: { text: "a spec", box: true } },
      { type: "create", id: "new:c", kind: "prompt", x: 0, y: 0, w: 50, h: 20, props: { text: "tiny", box: true } },
    ]);
    const a = get("shape:fresh-1");
    expect(a.props).toMatchObject({ w: 480 });
    expect(a.props).not.toHaveProperty("box");
    expect(a.meta).toMatchObject({ box: { h: 400 } });
    expect(a.meta).not.toHaveProperty("sized");
    expect(plainText(a.props!.richText)).toBe("a brief");
    expect(get("shape:fresh-3").props).toMatchObject({ w: 640 });
    expect(get("shape:fresh-3").meta).toMatchObject({ box: { h: 900 } });
    expect(get("shape:fresh-5").props).toMatchObject({ w: 200 });
    expect(get("shape:fresh-5").meta).toMatchObject({ box: { h: 160 } });
  });

  it("an update with box true turns a prompt into a text box that keeps its text width, and box false turns it back", () => {
    const boxed = write([{ type: "update", id: "fox", props: { box: true } }], [textShape("fox", { ref: "100", sized: true }, 300)])("shape:fox");
    expect(boxed.props).toMatchObject({ w: 384 });
    expect(boxed.meta).toEqual({ ref: "100", box: { h: 160 } });

    const back = write([{ type: "update", id: "spec", props: { box: false, text: "rewritten" } }], [textShape("spec", { ref: "spec", box: { h: 400 } }, 484)])("shape:spec");
    expect(back.props).toMatchObject({ w: 400 });
    expect(back.meta).toEqual({ ref: "spec", sized: true });
    expect(plainText(back.props!.richText)).toBe("rewritten");
  });

  it("a converted long prompt gets a box no taller than 400, and box true on a text box changes nothing", () => {
    const long = textShape("long", { ref: "101", sized: true }, 320, Array.from({ length: 80 }, (_, i) => `line ${i}`));
    expect(write([{ type: "update", id: "long", props: { box: true } }], [long])("shape:long").meta).toMatchObject({ box: { h: 400 } });
    const spec = textShape("spec", { ref: "spec", box: { h: 250 } }, 500);
    expect(prepareBatch([{ type: "update", id: "spec", props: { box: true } }], context([spec]))).toMatchObject({ ok: true, put: [] });
  });

  it("resizing a text box sets its width and height, kept at 200 by 160 or more", () => {
    const spec = textShape("spec", { ref: "spec", box: { h: 400 } }, 480);
    const resized = write([{ type: "resize", id: "spec", w: 700, h: 520 }], [spec])("shape:spec");
    expect(resized.props).toMatchObject({ w: 700 });
    expect(resized.meta).toEqual({ ref: "spec", box: { h: 520 } });
    expect(write([{ type: "resize", id: "spec", w: 10, h: 10 }], [spec])("shape:spec").meta).toEqual({ ref: "spec", box: { h: 160 } });
  });

  it("refuses a box that is not true or false", () => {
    expect(refusal([{ type: "create", id: "new:a", kind: "prompt", x: 0, y: 0, props: { text: "x", box: "yes" } }])).toBe("create: a prompt's props.box is true or false");
    expect(refusal([{ type: "update", id: "fox", props: { box: 1 } }], [textShape("fox", { ref: "100" })])).toBe("update: a prompt's props.box is true or false");
  });
});
