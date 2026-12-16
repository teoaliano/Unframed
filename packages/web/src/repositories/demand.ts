import type { ScreenShapeProps } from "@unframed/contracts";
import { pictureKeyOf, sameIds } from "@unframed/domain";
import { computed, react, type Editor } from "tldraw";
import type { EngineConnection } from "../rpc/engine.ts";
import { repositoryState } from "./store.ts";
import { tiersOf } from "./tiers.ts";

const WINDOW_CLIENT = `window-${Math.random().toString(36).slice(2, 10)}`;
const SEND_AFTER_MS = 250;
const RESEND_EVERY_MS = 10_000;

const NONE: ReadonlyArray<string> = [];

const hides = new Set<() => void>();
const onPageHide = () => {
  for (const hide of hides) hide();
};

const onHidden = (hide: () => void): (() => void) => {
  if (hides.size === 0) window.addEventListener("pagehide", onPageHide);
  hides.add(hide);
  return () => {
    hides.delete(hide);
    if (hides.size === 0) window.removeEventListener("pagehide", onPageHide);
  };
};

const installDemand = (engine: EngineConnection, project: string, client: string, wanted: () => ReadonlyArray<string>): (() => void) => {
  const state = repositoryState(project);
  let sent = NONE;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const send = (ids: ReadonlyArray<string>) => {
    if (!state.repository.get()) return;
    sent = ids;
    void engine.call("instances.demand", { project, client, ids: [...ids] }).catch(() => undefined);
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
  const stopHidden = onHidden(() => send(NONE));
  return () => {
    stop();
    clearTimeout(timer);
    clearInterval(heartbeat);
    stopHidden();
    if (sent.length > 0) send(NONE);
  };
};

export const installScreenDemand = (editor: Editor, engine: EngineConnection, project: string): (() => void) => {
  const wanted = computed("demanded instances", () => {
    const { entries } = tiersOf(project).get();
    const ids = new Set<string>();
    for (const shape of editor.getCurrentPageShapes()) {
      if (shape.type !== "screen") continue;
      const props = shape.props as ScreenShapeProps;
      if (entries.get(shape.id)?.near === true && pictureKeyOf(props) === undefined) ids.add(props.instance);
    }
    return [...ids].sort();
  }, { isEqual: sameIds });
  return installDemand(engine, project, WINDOW_CLIENT, () => wanted.get());
};

export const installFramesDemand = (engine: EngineConnection, project: string, instances: () => ReadonlyArray<string>): (() => void) =>
  installDemand(engine, project, `${WINDOW_CLIENT}-frames`, () => [...new Set(instances())].sort());

const installOneDemand = (engine: EngineConnection, project: string, client: string, instance: () => string | undefined): (() => void) =>
  installDemand(engine, project, `${WINDOW_CLIENT}-${client}`, () => {
    const id = instance();
    return id === undefined ? NONE : [id];
  });

export const installEditorDemand = (engine: EngineConnection, project: string, instance: () => string | undefined): (() => void) => installOneDemand(engine, project, "editor", instance);

export const installFocusDemand = (engine: EngineConnection, project: string, instance: () => string | undefined): (() => void) => installOneDemand(engine, project, "focus", instance);
