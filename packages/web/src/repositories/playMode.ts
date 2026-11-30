import { atom, type Atom } from "tldraw";

const playing = new Map<string, Atom<string | undefined>>();
const reloads = new Map<string, Atom<{ readonly screen: string; readonly n: number } | undefined>>();
const posts = new Map<string, (message: unknown) => void>();

export const playOf = (project: string): Atom<string | undefined> => {
  let found = playing.get(project);
  if (found === undefined) {
    found = atom(`play mode ${project}`, undefined);
    playing.set(project, found);
  }
  return found;
};

export const playReloadOf = (project: string): Atom<{ readonly screen: string; readonly n: number } | undefined> => {
  let found = reloads.get(project);
  if (found === undefined) {
    found = atom(`play reload ${project}`, undefined);
    reloads.set(project, found);
  }
  return found;
};

export const startPlay = (project: string, screen: string): void => {
  if (playOf(project).get() !== screen) playOf(project).set(screen);
};

export const stopPlay = (project: string, screen?: string): void => {
  const current = playOf(project).get();
  if (current === undefined || (screen !== undefined && current !== screen)) return;
  playOf(project).set(undefined);
};

export const reloadPlayed = (project: string, screen: string): void => {
  const store = playReloadOf(project);
  store.set({ screen, n: (store.get()?.n ?? 0) + 1 });
};

const postKey = (project: string, screen: string) => `${project}\n${screen}`;

export const registerScreenPost = (project: string, screen: string, post: ((message: unknown) => void) | undefined): void => {
  if (post === undefined) posts.delete(postKey(project, screen));
  else posts.set(postKey(project, screen), post);
};

export const postToScreen = (project: string, screen: string, message: unknown): void => {
  posts.get(postKey(project, screen))?.(message);
};
