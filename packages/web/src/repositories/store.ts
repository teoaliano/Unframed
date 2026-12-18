import type { Instance, Repository } from "@unframed/contracts";
import { atom, type Atom, useValue } from "tldraw";
import type { EngineConnection } from "../rpc/engine.ts";
import { notePictureLost } from "./pictureLost.ts";

export interface RepositoryState {
  readonly repository: Atom<Repository | null | undefined>;
  readonly instances: Atom<ReadonlyMap<string, Instance>>;
  readonly loaded: Atom<boolean>;
  readonly bridges: Atom<ReadonlyMap<string, boolean>>;
  readonly tooBig: Atom<ReadonlySet<string>>;
}

const states = new Map<string, RepositoryState>();

export const repositoryState = (project: string): RepositoryState => {
  let found = states.get(project);
  if (!found) {
    found = {
      repository: atom(`repository ${project}`, undefined),
      instances: atom(`instances ${project}`, new Map()),
      loaded: atom(`instances loaded ${project}`, false),
      bridges: atom(`screen bridges ${project}`, new Map()),
      tooBig: atom(`screen pictures too big ${project}`, new Set()),
    };
    states.set(project, found);
  }
  return found;
};

export const useRepositorySetup = (project: string) => useValue("repository setup", () => repositoryState(project).repository.get()?.setup ?? null, [project]);

const putInstance = (state: RepositoryState, instance: Instance) => state.instances.set(new Map(state.instances.get()).set(instance.id, instance));

export const watchRepository = (engine: EngineConnection, project: string): (() => void) => {
  const state = repositoryState(project);
  let stopped = false;
  let stopInstances: (() => void) | undefined;
  let stopLost: (() => void) | undefined;
  void engine
    .call("repositories.read", { project })
    .then(async ({ repository }) => {
      if (stopped) return;
      state.repository.set(repository);
      if (repository === null) return;
      stopInstances = engine.subscribe("instances.subscribe", { project }, (instance) => putInstance(state, instance));
      stopLost = engine.subscribe("screens.pictureLostChanges", { project }, ({ key, lost }) => notePictureLost(project, key, lost ?? undefined));
      const { instances } = await engine.call("instances.list", { project });
      if (stopped) return;
      for (const instance of instances) if (!state.instances.get().has(instance.id)) putInstance(state, instance);
      state.loaded.set(true);
    })
    .catch(() => undefined);
  return () => {
    stopped = true;
    stopInstances?.();
    stopLost?.();
  };
};

export const refreshRepository = async (engine: EngineConnection, project: string): Promise<void> => {
  const { repository } = await engine.call("repositories.read", { project });
  repositoryState(project).repository.set(repository);
};

export const noteBridge = (project: string, shapeId: string, bridge: boolean): void => {
  const { bridges } = repositoryState(project);
  if (bridges.get().get(shapeId) === bridge) return;
  bridges.set(new Map(bridges.get()).set(shapeId, bridge));
};

export const notePictureTooBig = (project: string, shapeId: string, tooBig: boolean): void => {
  const state = repositoryState(project);
  if (state.tooBig.get().has(shapeId) === tooBig) return;
  const next = new Set(state.tooBig.get());
  if (tooBig) next.add(shapeId);
  else next.delete(shapeId);
  state.tooBig.set(next);
};
