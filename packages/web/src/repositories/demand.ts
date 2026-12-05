import type { ScreenShapeProps } from "@unframed/contracts";
import { pictureKeyOf } from "@unframed/domain";
import { computed, react, type Editor } from "tldraw";
import type { EngineConnection } from "../rpc/engine.ts";
import { repositoryState } from "./store.ts";
import { tiersOf } from "./tiers.ts";

const WINDOW_CLIENT = `window-${Math.random().toString(36).slice(2, 10)}`;
const SEND_AFTER_MS = 250;
const RESEND_EVERY_MS = 10_000;

const NONE: ReadonlyArray<string> = [];

const sameIds = (a: ReadonlyArray<string>, b: ReadonlyArray<string>): boolean => a.length === b.length && a.every((id, index) => id === b[index]);

const installDemand = (engine: EngineConnection, project: string, client: string, wanted: () => ReadonlyArray<string>, focus = false): (() => void) => {
  const state = repositoryState(project);
  let sent = NONE;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const send = (ids: ReadonlyArray<string>) => {
    if (!state.repository.get()) return;
    sent = ids;
    void engine.call("instances.demand", { project, client, ids: [...ids], focus }).catch(() => undefined);
  };
  const stop = react("send screen demand", () => {
    const ids = state.repository.get() ? wanted() : NONE;
    clearTimeout(timer);
    if (sameIds(ids, sent)) return;
    timer = setTimeout(() => send(ids), SEND_AFTER_MS);
  });
  const heartbeat = setInterval(() => {
    if (sent.length > 0) send(sent);
  }, RESEND_EVERY_MS);
  const onHide = () => send(NONE);
  window.addEventListener("pagehide", onHide);
  return () => {
    stop();
    clearTimeout(timer);
    clearInterval(heartbeat);
    window.removeEventListener("pagehide", onHide);
    if (sent.length > 0) send(NONE);
  };
};

export const installScreenDemand = (editor: Editor, engine: EngineConnection, project: string): (() => void) => {
  const state = repositoryState(project);
  const wanted = computed("demanded instances", () => {
    const snapshots = state.snapshots.get();
    const { entries } = tiersOf(project).get();
    const ids = new Set<string>();
    for (const shape of editor.getCurrentPageShapes()) {
      if (shape.type !== "screen") continue;
      const props = shape.props as ScreenShapeProps;
      if (entries.get(shape.id)?.near === true && pictureKeyOf(props) === undefined && !snapshots.has(shape.id)) ids.add(props.instance);
    }
    return [...ids].sort();
  });
  const selected = computed("selected instance", () => {
    const ids = editor.getSelectedShapeIds();
    const only = ids.length === 1 ? editor.getShape(ids[0]!) : undefined;
    return only?.type === "screen" ? [(only.props as ScreenShapeProps).instance] : NONE;
  });
  const stops = [installDemand(engine, project, WINDOW_CLIENT, () => wanted.get()), installDemand(engine, project, `${WINDOW_CLIENT}-selected`, () => selected.get(), true)];
  return () => {
    for (const stop of stops) stop();
  };
};

export const installFramesDemand = (engine: EngineConnection, project: string, instances: () => ReadonlyArray<string>): (() => void) =>
  installDemand(engine, project, `${WINDOW_CLIENT}-frames`, () => [...new Set(instances())].sort());

export const installEditorDemand = (engine: EngineConnection, project: string, instance: () => string | undefined): (() => void) =>
  installDemand(
    engine,
    project,
    `${WINDOW_CLIENT}-editor`,
    () => {
      const id = instance();
      return id === undefined ? NONE : [id];
    },
    true,
  );
