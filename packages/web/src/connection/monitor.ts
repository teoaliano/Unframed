import { closeToast, showError } from "../toasts.tsx";

export const CONNECTION_LOST_MESSAGE = "Lost the connection to the local server. Reconnecting…";
const TOAST_ID = "connection-lost";
export const DISCONNECT_NOTICE_DELAY_MS = 2000;

export type SocketHealth = "up" | "down";

export class ConnectionMonitor {
  private rpc: SocketHealth = "down";
  private sync: SocketHealth = "up";
  private timer: ReturnType<typeof setTimeout> | undefined;
  private shown = false;

  constructor() {
    this.update();
  }

  setRpc(health: SocketHealth): void {
    this.rpc = health;
    this.update();
  }

  setSync(health: SocketHealth): void {
    this.sync = health;
    this.update();
  }

  private update(): void {
    const down = this.rpc === "down" || this.sync === "down";
    if (!down) {
      clearTimeout(this.timer);
      this.timer = undefined;
      if (this.shown) closeToast(TOAST_ID);
      this.shown = false;
      return;
    }
    if (this.timer !== undefined || this.shown) return;
    this.timer = setTimeout(() => {
      this.timer = undefined;
      this.shown = true;
      showError(CONNECTION_LOST_MESSAGE, { id: TOAST_ID, sticky: true });
    }, DISCONNECT_NOTICE_DELAY_MS);
  }
}

export const connectionMonitor = new ConnectionMonitor();
