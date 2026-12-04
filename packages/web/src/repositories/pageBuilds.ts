import { react, type Editor } from "tldraw";

export const STILL_MS = 250;

interface Build {
  readonly rank: () => number;
  readonly run: () => void;
}

interface Queue {
  readonly waiting: Set<Build>;
  frame: number | undefined;
  cameraChanged: number;
}

const queues = new WeakMap<Editor, Queue>();

const queueOf = (editor: Editor): Queue => {
  let found = queues.get(editor);
  if (found === undefined) {
    const queue: Queue = { waiting: new Set(), frame: undefined, cameraChanged: 0 };
    editor.disposables.add(
      react("page builds camera", () => {
        editor.getCameraState();
        queue.cameraChanged = performance.now();
      }),
    );
    found = queue;
    queues.set(editor, found);
  }
  return found;
};

const drain = (editor: Editor, queue: Queue) => {
  queue.frame = undefined;
  if (editor.getCameraState() === "moving" || performance.now() - queue.cameraChanged < STILL_MS) {
    queue.frame = requestAnimationFrame(() => drain(editor, queue));
    return;
  }
  let best: Build | undefined;
  let bestRank = Number.POSITIVE_INFINITY;
  for (const build of queue.waiting) {
    const rank = build.rank();
    if (best === undefined || rank < bestRank) {
      best = build;
      bestRank = rank;
    }
  }
  if (best !== undefined) {
    queue.waiting.delete(best);
    best.run();
  }
  if (queue.waiting.size > 0) queue.frame = requestAnimationFrame(() => drain(editor, queue));
};

export const schedulePageBuild = (editor: Editor, rank: () => number, run: () => void): (() => void) => {
  const queue = queueOf(editor);
  const build: Build = { rank, run };
  queue.waiting.add(build);
  queue.frame ??= requestAnimationFrame(() => drain(editor, queue));
  return () => {
    queue.waiting.delete(build);
  };
};
