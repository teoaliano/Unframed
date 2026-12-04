/**
 * The window's share of the live selection (spec 14, "The live selection"): it reports its
 * selection of this project to the engine when it changes, and selects what the engine asks.
 */
import { react, type Editor, type TLShapeId } from "tldraw";
import { roomShapeId } from "@unframed/domain";
import type { EngineConnection } from "../rpc/engine.ts";
import { renderSnapshot } from "./canvasSnapshot.ts";
import { activityOn, recordActivity, WINDOW_ID } from "../activity.ts";

/** Reports wait this long after the last change, so a drag reports once. */
const REPORT_DEBOUNCE_MS = 150;

const windowId = WINDOW_ID;
const SHAPES_LOGGED = 20;

export const installSelectionReporter = (editor: Editor, engine: EngineConnection, project: string): (() => void) => {
  let timer: ReturnType<typeof setTimeout> | undefined;
  let last: string | undefined;
  const report = (force = false) => {
    // Room ids, as the canvas holds them: the engine reads the selection against the room.
    const shapeIds: string[] = editor.getSelectedShapeIds().map((id) => String(id));
    const reported = shapeIds.join(" ");
    if (!force && reported === last) return;
    last = reported;
    void engine.call("selection.report", { project, windowId, shapeIds }).catch(() => undefined);
  };
  const schedule = () => {
    clearTimeout(timer);
    timer = setTimeout(report, REPORT_DEBOUNCE_MS);
  };
  const stopListening = editor.store.listen(schedule);
  let logged: string | undefined;
  const stopLogging = react("activity selection", () => {
    const ids = editor.getSelectedShapeIds();
    const key = ids.join(" ");
    if (key === logged || !activityOn()) return;
    logged = key;
    recordActivity("canvas.selection", { project, count: ids.length, shapes: ids.slice(0, SHAPES_LOGGED).map((id) => ({ id, type: editor.getShape(id)?.type })) });
  });
  const stopStream = engine.subscribe("selection.subscribe", { project, windowId }, (apply) => {
    if (apply.kind === "snapshot") {
      void renderSnapshot(editor, apply).then((result) => engine.call("selection.snapshotResult", result).catch(() => undefined));
      return;
    }
    const present = apply.shapeIds.map((id) => roomShapeId(id) as TLShapeId).filter((id) => editor.getShape(id) !== undefined);
    editor.setSelectedShapes(present);
    clearTimeout(timer);
    report(true);
  });
  const stopState = engine.onStateChange((state) => {
    if (state === "open") report(true);
  });
  report(true);
  return () => {
    clearTimeout(timer);
    stopState();
    stopLogging();
    stopListening();
    stopStream();
  };
};
