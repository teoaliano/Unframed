import { useSyncExternalStore } from "react";

let open = false;
const listeners = new Set<() => void>();

const set = (next: boolean): void => {
  if (open === next) return;
  open = next;
  for (const listener of listeners) listener();
};

export const openHome = (): void => set(true);
export const closeHome = (): void => set(false);
export const toggleHome = (): void => set(!open);

const subscribe = (listener: () => void): (() => void) => {
  listeners.add(listener);
  return () => void listeners.delete(listener);
};

export const useHomeOpen = (): boolean => useSyncExternalStore(subscribe, () => open);
