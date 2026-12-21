/**
 * Messages the engine sends its parent process over IPC. Part of the hosting contract
 * with the desktop shell: renaming a field breaks every installed app.
 */
export type ReadyMessage = { type: "ready"; port: number; previewPort: number };

/** Sent only when hosted: the shell reveals these absolute paths natively. */
export type RevealMessage = { type: "reveal"; files: string[] };

/** Hosting contract: the shell holds a power blocker while a device is connected. */
export type KeepAwakeMessage = { type: "keep-awake"; on: boolean };

export type EngineIpcMessage = ReadyMessage | RevealMessage | KeepAwakeMessage;

/** Hosting contract: the shell dispatches this event on window, with the link as its detail. */
export const OPEN_LINK_EVENT = "unframed:open-link";

/** Hosting contract: the shell dispatches this event on window, with its updater state as the detail, after every change and every page load. */
export const UPDATE_STATE_EVENT = "unframed:update-state";

/** Hosting contract: the page opens these with window.open and the shell acts on them. */
export const UPDATE_URLS = {
  check: "unframed-update://check",
  download: "unframed-update://download",
  install: "unframed-update://install",
} as const;

export type DesktopUpdateStatus = "disabled" | "idle" | "checking" | "error" | "available" | "downloading" | "downloaded" | "installing";

export interface DesktopUpdateState {
  readonly status: DesktopUpdateStatus;
  readonly currentVersion: string;
  readonly availableVersion: string | null;
  readonly downloadedVersion: string | null;
  readonly percent: number | null;
  readonly message: string | null;
  readonly notAppliedVersion: string | null;
  readonly checkedAt: number | null;
}
