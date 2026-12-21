import { useSyncExternalStore } from "react";

export type SidebarSection = "pages" | "agent" | "library" | "kit";

let section: SidebarSection | null = null;
const listeners = new Set<() => void>();

const set = (next: SidebarSection | null) => {
  if (next === section) return;
  section = next;
  for (const listener of listeners) listener();
};

export const sidebar = {
  section: (): SidebarSection | null => section,
  open: (next: SidebarSection) => set(next),
  close: () => set(null),
  toggle: (next: SidebarSection) => set(section === next ? null : next),
  closeIf: (which: SidebarSection) => {
    if (section === which) set(null);
  },
};

const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => void listeners.delete(listener);
};

export const useSidebarSection = (): SidebarSection | null => useSyncExternalStore(subscribe, sidebar.section);
