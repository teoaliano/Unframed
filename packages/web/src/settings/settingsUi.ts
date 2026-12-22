import { UnframedError, type ElevenLabsStatus, type KeyStatus, type Settings, type VercelStatus } from "@unframed/contracts";
import { OAUTH_ATTEMPT_MS, OAUTH_NOTHING_CAME_BACK } from "@unframed/domain";
import { useSyncExternalStore } from "react";
import type { EngineConnection } from "../rpc/engine.ts";
import { showError, showNotice } from "../toasts.tsx";
import { OPEN_SETTINGS, type OpenSettingsDetail, type SettingsSection } from "./settingsEvents.ts";

export const POLL_MS = 1500;
export const CONNECTED_MESSAGE = "Connected to OpenRouter.";
export const CONNECTION_LOST = "That connection was lost before it finished. Try connecting again.";
export const CONNECT_FAILED = "Connecting failed. Try again.";

const messageOf = (error: unknown) => (error instanceof UnframedError || error instanceof Error ? error.message : String(error));

export interface PendingConnection {
  readonly since: number;
  readonly authorizeUrl: string;
  readonly hadKey: boolean;
}

export interface SettingsUiState {
  readonly settings: Settings | undefined;
  readonly open: boolean;
  readonly section: SettingsSection;
  readonly keyStatus: KeyStatus | undefined;
  readonly elevenLabsStatus: ElevenLabsStatus | undefined;
  readonly vercelStatus: VercelStatus | undefined;
  readonly connection: PendingConnection | undefined;
  readonly starting: boolean;
  readonly report: { readonly id: number; readonly message: string } | undefined;
  readonly resets: number;
}

export class SettingsUi {
  private state: SettingsUiState = { settings: undefined, open: false, section: "generation", keyStatus: undefined, elevenLabsStatus: undefined, vercelStatus: undefined, connection: undefined, starting: false, report: undefined, resets: 0 };
  private readonly listeners = new Set<() => void>();
  private readonly engine: EngineConnection;
  private poller: ReturnType<typeof setInterval> | undefined;
  private polling = false;
  private statusFetch = 0;
  private elevenLabsFetch = 0;
  private vercelFetch = 0;
  private cancelling: Promise<void> = Promise.resolve();
  private stopSettings: (() => void) | undefined;

  constructor(engine: EngineConnection) {
    this.engine = engine;
  }

  current = (): SettingsUiState => this.state;

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => void this.listeners.delete(listener);
  };

  private set(patch: Partial<SettingsUiState>) {
    this.state = { ...this.state, ...patch };
    for (const listener of this.listeners) listener();
  }

  start(): () => void {
    if (this.stopSettings) return this.stopSettings;
    const stop = this.engine.subscribe("settings.subscribe", undefined, (settings) => this.set({ settings }));
    const onOpen = (event: Event) => this.open((event as CustomEvent<OpenSettingsDetail>).detail?.section);
    window.addEventListener(OPEN_SETTINGS, onOpen);
    this.stopSettings = () => {
      stop();
      window.removeEventListener(OPEN_SETTINGS, onOpen);
      this.stopSettings = undefined;
    };
    return this.stopSettings;
  }

  setSettings(settings: Settings) {
    this.set({ settings });
  }

  open(section?: SettingsSection) {
    this.set({ open: true, report: undefined, ...(section === undefined ? {} : { section }) });
  }

  showSection(section: SettingsSection) {
    this.set({ section });
  }

  close() {
    this.set({ open: false, report: undefined });
  }

  report(message: string) {
    if (this.state.open) this.set({ report: { id: (this.state.report?.id ?? 0) + 1, message } });
    else showError(message);
  }

  clearKeyStatus() {
    this.statusFetch++;
    this.set({ keyStatus: undefined });
  }

  clearElevenLabsStatus() {
    this.elevenLabsFetch++;
    this.set({ elevenLabsStatus: undefined });
  }

  async fetchElevenLabsStatus(): Promise<void> {
    const fetch = ++this.elevenLabsFetch;
    const status = await this.engine.call("elevenlabs.status").catch(() => undefined);
    if (fetch === this.elevenLabsFetch) this.set({ elevenLabsStatus: status });
  }

  clearVercelStatus() {
    this.vercelFetch++;
    this.set({ vercelStatus: undefined });
  }

  async fetchVercelStatus(): Promise<void> {
    const fetch = ++this.vercelFetch;
    const status = await this.engine.call("vercel.status").catch(() => undefined);
    if (fetch === this.vercelFetch) this.set({ vercelStatus: status });
  }

  async fetchKeyStatus(): Promise<void> {
    const fetch = ++this.statusFetch;
    const status = await this.engine.call("oauth.status").catch(() => undefined);
    if (fetch === this.statusFetch) this.set({ keyStatus: status });
  }

  connect() {
    const blankTabOpenedInClick = window.open("", "_blank");
    if (blankTabOpenedInClick) blankTabOpenedInClick.opener = null;
    const hadKey = this.state.settings?.hasKey === true;
    this.stopPolling();
    this.set({ connection: undefined, starting: true, report: undefined, resets: this.state.resets + 1 });
    void (async () => {
      await this.cancelling;
      try {
        const { authorizeUrl } = await this.engine.call("oauth.start");
        if (blankTabOpenedInClick) blankTabOpenedInClick.location.href = authorizeUrl;
        this.set({ starting: false, connection: { since: Date.now(), authorizeUrl, hadKey } });
        this.poller = setInterval(() => void this.tick(), POLL_MS);
      } catch (error) {
        blankTabOpenedInClick?.close();
        this.set({ starting: false });
        this.report(messageOf(error));
      }
    })();
  }

  cancel() {
    this.stopPolling();
    this.cancelling = (async () => {
      const answer = await this.engine.call("oauth.cancel").catch(() => undefined);
      if (answer?.renderCleanupError !== undefined) this.report(answer.renderCleanupError);
      const settings = await this.engine.call("settings.get").catch(() => undefined);
      if (settings) this.set({ settings });
    })();
  }

  keyChosen() {
    this.stopPolling();
  }

  private stopPolling() {
    clearInterval(this.poller);
    this.poller = undefined;
    if (this.state.connection !== undefined || this.state.starting) this.set({ connection: undefined, starting: false });
  }

  private async tick() {
    const connection = this.state.connection;
    if (connection === undefined || this.polling) return;
    if (Date.now() - connection.since > OAUTH_ATTEMPT_MS) {
      this.stopPolling();
      this.report(OAUTH_NOTHING_CAME_BACK);
      return;
    }
    this.polling = true;
    try {
      let answer;
      try {
        answer = await this.engine.call("oauth.pending");
      } catch {
        return;
      }
      if (this.state.connection !== connection) return;
      if (answer.state === "failed") {
        this.stopPolling();
        this.report(answer.reason === "" ? CONNECT_FAILED : answer.reason);
      } else if (answer.state === "none") {
        this.stopPolling();
        this.report(CONNECTION_LOST);
      } else if (answer.state === "done") {
        await this.landed(connection);
      }
    } finally {
      this.polling = false;
    }
  }

  private async landed(connection: PendingConnection) {
    const [settings, keyStatus] = await Promise.all([
      this.engine.call("settings.get").catch(() => undefined),
      this.engine.call("oauth.status").catch(() => undefined),
    ]);
    if (this.state.connection !== connection) return;
    this.stopPolling();
    this.statusFetch++;
    showNotice(CONNECTED_MESSAGE, "info");
    const freeTier = keyStatus !== undefined && "isFreeTier" in keyStatus && keyStatus.isFreeTier;
    const open = connection.hadKey || freeTier ? this.state.open : false;
    this.set({
      ...(settings ? { settings } : {}),
      keyStatus,
      open,
      report: undefined,
      resets: connection.hadKey ? this.state.resets + 1 : this.state.resets,
    });
  }
}

export const useSettingsUi = (ui: SettingsUi): SettingsUiState => useSyncExternalStore(ui.subscribe, ui.current);
