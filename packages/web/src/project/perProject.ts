import { atom, type Atom } from "tldraw";

export interface PerProject<T> {
  readonly of: (project: string) => Atom<T>;
  readonly get: (project: string) => Atom<T> | undefined;
  readonly keep: (project: string, value: Atom<T>) => () => void;
}

export const perProject = <T>(name: string, initial: () => T): PerProject<T> => {
  const atoms = new Map<string, Atom<T>>();
  return {
    of: (project) => {
      let found = atoms.get(project);
      if (found === undefined) {
        found = atom(`${name} ${project}`, initial());
        atoms.set(project, found);
      }
      return found;
    },
    get: (project) => atoms.get(project),
    keep: (project, value) => {
      atoms.set(project, value);
      return () => {
        if (atoms.get(project) === value) atoms.delete(project);
      };
    },
  };
};
