import type { PictureLost } from "@unframed/domain";
import { lostSomething, RecentMap } from "@unframed/domain";
import { useEffect, useState } from "react";
import { useEngine } from "../context.ts";
import { notePictureLoss } from "../fps/screens.ts";

const KNOWN_LIMIT = 500;

const known = new RecentMap<string, Promise<PictureLost | null>>(KNOWN_LIMIT);
const changes = new EventTarget();

const slot = (project: string, key: string) => `${project}\n${key}`;

export const notePictureLost = (project: string, key: string | null, lost: PictureLost | undefined): void => {
  if (key === null) return;
  known.set(slot(project, key), Promise.resolve(lost ?? null));
  changes.dispatchEvent(new Event(slot(project, key)));
};

export const usePictureLost = (project: string, shapeId: string, key: string): PictureLost | null | undefined => {
  const engine = useEngine();
  const at = slot(project, key);
  const [lost, setLost] = useState<{ readonly at: string; readonly lost: PictureLost | null } | undefined>(undefined);
  const [noted, setNoted] = useState(0);
  useEffect(() => {
    const changed = () => setNoted((count) => count + 1);
    changes.addEventListener(at, changed);
    return () => changes.removeEventListener(at, changed);
  }, [at]);
  useEffect(() => {
    let current = true;
    let pending = known.get(at);
    if (pending === undefined) {
      pending = engine.call("screens.pictureLost", { project, key }).then(
        (answer) => answer.lost,
        () => {
          known.delete(at);
          return null;
        },
      );
      known.set(at, pending);
    }
    void pending.then((value) => {
      if (current) setLost({ at, lost: value });
    });
    return () => {
      current = false;
    };
  }, [engine, at, project, key, noted]);
  const shown = lost?.at === at ? lost.lost : undefined;
  const lossy = shown !== undefined && shown !== null && lostSomething(shown);
  useEffect(() => {
    notePictureLoss(`${project}\n${shapeId}`, lossy);
    return () => notePictureLoss(`${project}\n${shapeId}`, false);
  }, [project, shapeId, lossy]);
  return shown;
};
