import { UnframedError } from "@unframed/contracts";
import type { LibraryEntry } from "@unframed/domain";
import { useCallback, useEffect, useMemo, useState } from "react";
import { useEngine } from "../context.ts";
import { useFeature } from "../features.ts";
import { builtInPresets } from "./systemPresets.ts";
import { systemKitPresets } from "./systemKits.ts";

const messageOf = (error: unknown) => (error instanceof UnframedError || error instanceof Error ? error.message : String(error));

const listeners = new Set<() => void>();

/** Tells every open view of the library to read it again. */
export const libraryChanged = (): void => {
  for (const listener of listeners) listener();
};

interface LibraryEntries {
  readonly entries: ReadonlyArray<LibraryEntry>;
  readonly loaded: boolean;
  readonly readFailure: string | undefined;
}

/** Your presets, the built-in ones and the system kits, read again whenever the library changes; flows only with the nodes feature on. */
export const useLibraryEntries = (): LibraryEntries => {
  const engine = useEngine();
  const nodesOn = useFeature("nodes");
  const [presets, setPresets] = useState<ReadonlyArray<LibraryEntry>>([]);
  const [kits, setKits] = useState<ReadonlyArray<LibraryEntry>>([]);
  const [readFailure, setReadFailure] = useState<string>();
  const [loaded, setLoaded] = useState(false);

  const load = useCallback(async () => {
    setKits(await systemKitPresets().catch(() => []));
    try {
      const { presets: listed } = await engine.call("library.list");
      setPresets(listed as unknown as LibraryEntry[]);
      setReadFailure(undefined);
    } catch (error) {
      setPresets([]);
      setReadFailure(messageOf(error));
    } finally {
      setLoaded(true);
    }
  }, [engine]);

  useEffect(() => {
    void load();
    const reload = () => void load();
    listeners.add(reload);
    return () => void listeners.delete(reload);
  }, [load]);

  const entries = useMemo(() => [...presets, ...builtInPresets(), ...kits].filter((preset) => nodesOn || preset.kind !== "flow"), [presets, kits, nodesOn]);
  return { entries, loaded, readFailure };
};
