import type { ScreenShapeProps } from "@unframed/contracts";
import { PRESTART_HOVER_MS, fillingScreen } from "@unframed/domain";
import { react, unsafe__withoutCapture, type Editor } from "tldraw";
import type { EngineConnection } from "../rpc/engine.ts";
import { repositoryState } from "./store.ts";

export const installPrestart = (editor: Editor, engine: EngineConnection, project: string): (() => void) => {
  const state = repositoryState(project);
  const ask = (instance: string) => {
    if (state.instances.__unsafe__getWithoutCapture().get(instance)?.state !== "stopped") return;
    void engine.call("instances.prestart", { project, id: instance }).catch(() => undefined);
  };

  let opened = false;
  const stopOpen = react("prestart last used instance", () => {
    if (opened || !state.repository.get()) return;
    opened = true;
    void engine.call("instances.prestart", { project }).catch(() => undefined);
  });

  let hover: ReturnType<typeof setTimeout> | undefined;
  const stopHover = react("prestart hovered screen", () => {
    clearTimeout(hover);
    const id = editor.getHoveredShapeId();
    const shape = id === null ? undefined : editor.getShape(id);
    if (shape?.type !== "screen" || editor.getSelectedShapeIds().includes(shape.id)) return;
    const instance = (shape.props as ScreenShapeProps).instance;
    hover = setTimeout(() => ask(instance), PRESTART_HOVER_MS);
  });

  const placed = editor.getCamera();
  const stopFill = react("prestart screen filling the view", () => {
    if (editor.getCameraState() === "moving") return;
    const camera = editor.getCamera();
    if (camera.x === placed.x && camera.y === placed.y && camera.z === placed.z) return;
    const screens = editor.getCurrentPageShapes().flatMap((shape) => {
      if (shape.type !== "screen") return [];
      const bounds = editor.getShapePageBounds(shape.id);
      return bounds === undefined ? [] : [{ bounds, instance: (shape.props as ScreenShapeProps).instance }];
    });
    const filling = fillingScreen(editor.getViewportPageBounds(), screens);
    if (filling !== undefined) unsafe__withoutCapture(() => ask(filling.instance));
  });

  return () => {
    stopOpen();
    stopHover();
    stopFill();
    clearTimeout(hover);
  };
};
