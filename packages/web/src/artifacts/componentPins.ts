import type { ComponentPin } from "@unframed/contracts";
import { perProject } from "../project/perProject.ts";
import type { EngineConnection } from "../rpc/engine.ts";

export const pinsOf = perProject<ReadonlyMap<string, ReadonlyArray<ComponentPin>>>("component pins", () => new Map()).of;

export const watchComponentPins = (engine: EngineConnection, project: string): (() => void) => {
  const store = pinsOf(project);
  return engine.subscribe("component.pins", { project }, (item) => {
    const next = new Map(store.get());
    next.set(item.file, item.pins);
    store.set(next);
  });
};

export const countUsing = (project: string, tag: string, files: ReadonlyArray<string>): number => {
  const pins = pinsOf(project).get();
  return files.filter((file) => (pins.get(file) ?? []).some((pin) => pin.tag === tag)).length;
};
