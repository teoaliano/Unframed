import { atom, react, type Atom, type Editor } from "tldraw";

const SETTLE_MS = 150;

const watched = new WeakMap<Editor, Atom<boolean>>();

export const zoomingOf = (editor: Editor): Atom<boolean> => {
  const known = watched.get(editor);
  if (known !== undefined) return known;
  const zooming = atom("canvas zooming", false);
  watched.set(editor, zooming);
  let last = editor.getZoomLevel();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const stop = react("watch canvas zoom", () => {
    const zoom = editor.getZoomLevel();
    if (zoom === last) return;
    last = zoom;
    zooming.set(true);
    clearTimeout(timer);
    timer = setTimeout(() => zooming.set(false), SETTLE_MS);
  });
  editor.disposables.add(() => {
    stop();
    clearTimeout(timer);
  });
  return zooming;
};
