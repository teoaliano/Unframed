import { atom, type Atom } from "tldraw";

export const projectAtom = <T>(label: string, initial: T): ((project: string) => Atom<T>) => {
  const atoms = new Map<string, Atom<T>>();
  return (project) => {
    let found = atoms.get(project);
    if (found === undefined) {
      found = atom(`${label} ${project}`, initial);
      atoms.set(project, found);
    }
    return found;
  };
};
