import type { PictureLost } from "@unframed/domain";
import { lostSomething, RecentMap } from "@unframed/domain";
import { useEffect, useState } from "react";
import { useEngine } from "../context.ts";
import { notePictureLoss } from "../fps/screens.ts";

const KNOWN_LIMIT = 500;

const known = new RecentMap<string, PictureLost | null>(KNOWN_LIMIT);
const asked = new Map<string, Promise<PictureLost | null>>();

const slot = (project: string, key: string) => `${project}\n${key}`;

export const notePictureLost = (project: string, key: string | null, lost: PictureLost | undefined): void => {
  if (key !== null) known.set(slot(project, key), lost ?? null);
};

export const usePictureLost = (project: string, shapeId: string, key: string): PictureLost | null | undefined => {
  const engine = useEngine();
  const at = slot(project, key);
  const [lost, setLost] = useState<{ readonly at: string; readonly lost: PictureLost | null } | undefined>(undefined);
  useEffect(() => {
    let current = true;
    const ready = known.get(at);
    if (ready !== undefined) setLost({ at, lost: ready });
    else {
      const pending =
        asked.get(at) ??
        engine.call("screens.pictureLost", { project, key }).then(
          (answer) => {
            known.set(at, answer.lost);
            return answer.lost;
          },
          () => null,
        );
      asked.set(at, pending);
      void pending.then((value) => {
        asked.delete(at);
        if (current) setLost({ at, lost: value });
      });
    }
    return () => {
      current = false;
    };
  }, [engine, at, project, key]);
  const shown = lost?.at === at ? lost.lost : undefined;
  const lossy = shown !== undefined && shown !== null && lostSomething(shown);
  useEffect(() => {
    notePictureLoss(`${project}\n${shapeId}`, lossy);
    return () => notePictureLoss(`${project}\n${shapeId}`, false);
  }, [project, shapeId, lossy]);
  return shown;
};
