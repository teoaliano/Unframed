import { useEffect, useRef } from "react";
import { Box, intersectPolygonPolygon, react, useEditor, type Editor, type TLShapeId, type VecLike } from "tldraw";
import { useCanvasProject } from "../context.ts";
import { shownFrames } from "./framePool.tsx";

const outlineOf = (editor: Editor, viewport: Box, shapeId: TLShapeId): VecLike[] => {
  const bounds = editor.getShapePageBounds(shapeId);
  if (bounds === undefined || !viewport.collides(bounds)) return [];
  const mask = editor.getShapeMask(shapeId);
  return mask === undefined ? bounds.corners : (intersectPolygonPolygon(bounds.corners, mask) ?? []);
};

export const FrameOverlays = () => {
  const editor = useEditor();
  const project = useCanvasProject();
  const canvas = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    let drawn = false;
    return react("screen frame overlays", () => {
      const element = canvas.current;
      const context = element?.getContext("2d");
      if (!element || !context) return;
      const viewport = editor.getViewportPageBounds();
      const outlines = shownFrames(project)
        .map((shapeId) => outlineOf(editor, viewport, shapeId as TLShapeId))
        .filter((outline) => outline.length > 2);
      if (outlines.length === 0 && !drawn) return;
      const { devicePixelRatio: dpr, screenBounds } = editor.getInstanceState();
      const width = Math.ceil(screenBounds.w * dpr);
      const height = Math.ceil(screenBounds.h * dpr);
      if (element.width !== width || element.height !== height) {
        element.width = width;
        element.height = height;
        element.style.width = `${screenBounds.w}px`;
        element.style.height = `${screenBounds.h}px`;
      }
      context.setTransform(1, 0, 0, 1, 0, 0);
      context.clearRect(0, 0, element.width, element.height);
      drawn = outlines.length > 0;
      if (!drawn) return;
      const camera = editor.getCamera();
      const scale = dpr * camera.z;
      context.save();
      context.setTransform(scale, 0, 0, scale, scale * camera.x, scale * camera.y);
      context.beginPath();
      for (const [first, ...rest] of outlines) {
        context.moveTo(first!.x, first!.y);
        for (const point of rest) context.lineTo(point.x, point.y);
        context.closePath();
      }
      context.clip();
      for (const { util, overlays } of editor.overlays.getActiveOverlayEntries()) {
        context.save();
        util.render(context, overlays);
        context.restore();
      }
      context.restore();
    });
  }, [editor, project]);
  return <canvas ref={canvas} className="pointer-events-none absolute top-0 left-0" data-screen-frame-overlays="" />;
};
