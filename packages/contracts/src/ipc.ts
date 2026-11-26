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

/**
 * Hosting contract: the shell opens an `unframed://project/...` link by dispatching this event on
 * `window`, with the link as its `detail`. The web queues it until the projects have loaded.
 */
export const OPEN_LINK_EVENT = "unframed:open-link";
