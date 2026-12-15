import { UPDATE_STATE_EVENT, UPDATE_URLS, type DesktopUpdateState, type DesktopUpdateStatus } from "@unframed/contracts";
import { useSyncExternalStore } from "react";

const STATUSES: ReadonlySet<string> = new Set<DesktopUpdateStatus>(["disabled", "idle", "checking", "error", "available", "downloading", "downloaded", "installing"]);

let current: DesktopUpdateState | null = null;
const listeners = new Set<() => void>();

const stateOf = (detail: unknown): DesktopUpdateState | null => {
  if (typeof detail !== "object" || detail === null) return null;
  const state = detail as Partial<DesktopUpdateState>;
  if (typeof state.status !== "string" || !STATUSES.has(state.status) || typeof state.currentVersion !== "string") return null;
  return {
    status: state.status,
    currentVersion: state.currentVersion,
    availableVersion: state.availableVersion ?? null,
    downloadedVersion: state.downloadedVersion ?? null,
    percent: typeof state.percent === "number" ? state.percent : null,
    message: state.message ?? null,
    notAppliedVersion: state.notAppliedVersion ?? null,
    checkedAt: typeof state.checkedAt === "number" ? state.checkedAt : null,
  };
};

export const installUpdateInbox = (): void => {
  window.addEventListener(UPDATE_STATE_EVENT, (event) => {
    const next = stateOf((event as CustomEvent<unknown>).detail);
    if (!next) return;
    current = next;
    for (const listener of listeners) listener();
  });
};

const subscribe = (listener: () => void): (() => void) => {
  listeners.add(listener);
  return () => void listeners.delete(listener);
};

export const useDesktopUpdates = (): DesktopUpdateState | null => useSyncExternalStore(subscribe, () => current);

export type UpdateAction = keyof typeof UPDATE_URLS;

export const askShell = (action: UpdateAction): void => void window.open(UPDATE_URLS[action]);

export interface UpdateView {
  readonly line: string | null;
  readonly action: { readonly kind: UpdateAction; readonly label: string } | null;
  readonly busy: boolean;
}

const at = (time: number): string => new Date(time).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });

export const updateView = (state: DesktopUpdateState): UpdateView => {
  const check = { kind: "check", label: "Check for updates" } as const;
  switch (state.status) {
    case "disabled":
      return { line: "This build does not update itself.", action: null, busy: false };
    case "checking":
      return { line: null, action: check, busy: true };
    case "error":
      return { line: `Couldn't check for updates: ${state.message ?? "unknown error"}`, action: check, busy: false };
    case "available":
      return state.message
        ? { line: `Couldn't download Unframed ${state.availableVersion}: ${state.message}`, action: { kind: "download", label: "Try again" }, busy: false }
        : { line: `Unframed ${state.availableVersion} is available.`, action: { kind: "download", label: "Download" }, busy: false };
    case "downloading":
      return { line: null, action: { kind: "download", label: `Download ${state.percent ?? 0}%` }, busy: true };
    case "downloaded":
      return state.message
        ? { line: `Couldn't install Unframed ${state.downloadedVersion}: ${state.message}`, action: { kind: "install", label: "Try again" }, busy: false }
        : { line: `Unframed ${state.downloadedVersion} is ready. Restart to finish updating.`, action: { kind: "install", label: "Restart to update" }, busy: false };
    case "installing":
      return { line: null, action: { kind: "install", label: "Restart to update" }, busy: true };
    case "idle":
      return {
        line: state.notAppliedVersion
          ? `The update to ${state.notAppliedVersion} did not install.`
          : state.checkedAt === null
            ? "Unframed checks for updates every hour."
            : `You're up to date. Last checked at ${at(state.checkedAt)}.`,
        action: check,
        busy: false,
      };
  }
};
