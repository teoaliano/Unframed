import { atom, useValue, type Atom } from "tldraw";
import { useEffect } from "react";
import type { EngineConnection } from "../rpc/engine.ts";
import { useFeature } from "../features.ts";
import { useIsDevice } from "../deviceMode.ts";

const REFRESH_MS = 30 * 60 * 1000;

const bases: Atom<ReadonlyMap<string, string>> = atom("native preview bases", new Map());

export const nativePreviewBase = (project: string): string | undefined => bases.get().get(project);

export const hasDevicePreviews = (): boolean => bases.get().size > 0;

export const useNativePreviews = (engine: EngineConnection, project: string): string | undefined => {
  const on = useFeature("native-app") && useIsDevice();
  useEffect(() => {
    if (!on) return;
    let live = true;
    const load = () =>
      void engine.call("native.previewBase", { project }).then(
        ({ base }) => {
          if (!live || base === null) return;
          bases.update((current) => new Map(current).set(project, base));
        },
        () => undefined,
      );
    load();
    const timer = setInterval(load, REFRESH_MS);
    return () => {
      live = false;
      clearInterval(timer);
    };
  }, [engine, project, on]);
  return useValue("native preview base", () => bases.get().get(project), [project]);
};

export const nativePreviewUrl = (base: string, kind: string, file: string, editor: boolean): string =>
  kind === "motion" ? `${base}/hyperframes-viewer.html?c=${encodeURIComponent(file)}${editor ? "&ui=editor" : ""}` : `${base}/${encodeURIComponent(file)}`;
