import { NATIVE_KEY_PROTOCOL } from "@unframed/contracts";
import { NATIVE_KEY_PATTERN } from "@unframed/domain";

declare global {
  interface Window {
    unframedEngineOrigin?: unknown;
    unframedDeviceKey?: unknown;
  }
}

export const nativeEngineOrigin = (): string | undefined => {
  const origin = typeof window === "undefined" ? undefined : window.unframedEngineOrigin;
  if (typeof origin !== "string") return undefined;
  try {
    const url = new URL(origin);
    return url.protocol === "https:" ? url.origin : undefined;
  } catch {
    return undefined;
  }
};

export const socketBase = (location: Location): string => {
  const origin = nativeEngineOrigin();
  if (origin !== undefined) return `wss://${new URL(origin).host}`;
  return `${location.protocol === "https:" ? "wss" : "ws"}://${location.host}`;
};

export const installNativeSockets = (): void => {
  const origin = nativeEngineOrigin();
  const key = window.unframedDeviceKey;
  if (origin === undefined || typeof key !== "string" || !NATIVE_KEY_PATTERN.test(key)) return;
  const host = new URL(origin).host;
  const Original = window.WebSocket;
  if ((Original as unknown as { unframedWrapped?: boolean }).unframedWrapped === true) return;
  const Wrapped = function (this: WebSocket, url: string | URL, protocols?: string | string[]) {
    const target = new URL(String(url), window.location.href);
    if (target.protocol !== "wss:" || target.host !== host) return new Original(url, protocols);
    const given = protocols === undefined ? [] : Array.isArray(protocols) ? protocols : [protocols];
    return new Original(target, [...given, `${NATIVE_KEY_PROTOCOL}${key}`]);
  } as unknown as typeof WebSocket;
  Object.assign(Wrapped, { CONNECTING: 0, OPEN: 1, CLOSING: 2, CLOSED: 3, unframedWrapped: true });
  Wrapped.prototype = Original.prototype;
  window.WebSocket = Wrapped;
};
