import { useCallback, useEffect, useState } from "react";
import type { EngineConnection } from "../rpc/engine.ts";

/** The preference keeps the agent rail's old key, so a width set before the sidebar carries over. */
export const SIDEBAR_PREFS_KEY = "agent.rail";

const readWidth = (value: unknown): number | undefined => {
  if (typeof value !== "object" || value === null) return undefined;
  const { w } = value as { w?: unknown };
  return typeof w === "number" && Number.isFinite(w) ? w : undefined;
};

let known: number | undefined;

export const useSidebarWidth = (engine: EngineConnection) => {
  const [width, setWidth] = useState<number | undefined>(known);
  useEffect(() => {
    if (known !== undefined) return;
    let live = true;
    engine
      .call("preferences.get", { keys: [SIDEBAR_PREFS_KEY] })
      .then(({ values }) => {
        const read = readWidth(values[SIDEBAR_PREFS_KEY]);
        if (read === undefined) return;
        known ??= read;
        if (live) setWidth(known);
      })
      .catch(() => undefined);
    return () => {
      live = false;
    };
  }, [engine]);
  const save = useCallback(
    (next: number) => {
      known = next;
      setWidth(next);
      engine.call("preferences.set", { key: SIDEBAR_PREFS_KEY, value: { w: next } }).catch(() => undefined);
    },
    [engine],
  );
  return [width, save] as const;
};
