import { CanvasToPanel, NATIVE_BRIDGE_VERSION, NATIVE_PANEL_HANDLER, PanelToCanvas, type NativeMarker } from "@unframed/contracts";
import * as Schema from "effect/Schema";
import { useEffect, useRef } from "react";
import { useFeature } from "../features.ts";

declare global {
  interface Window {
    unframedNative?: unknown;
    unframedPanel?: { receive: (message: unknown) => boolean };
    webkit?: { messageHandlers?: Record<string, { postMessage(message: unknown): void } | undefined> };
  }
}

const decodeIncoming = Schema.decodeUnknownOption(PanelToCanvas);
const encodeOutgoing = Schema.encodeSync(CanvasToPanel);

const marker = (): NativeMarker | undefined => {
  const value = typeof window === "undefined" ? undefined : window.unframedNative;
  if (typeof value !== "object" || value === null) return undefined;
  const { app, bridge } = value as { app?: unknown; bridge?: unknown };
  return app === "unframed-native" && typeof bridge === "number" ? { app, bridge } : undefined;
};

export const nativeMarkerKnown = (): boolean => marker()?.bridge === NATIVE_BRIDGE_VERSION;

export const useNativePanel = (): boolean => {
  const on = useFeature("native-app");
  return on && nativeMarkerKnown();
};

const listeners = new Set<(message: PanelToCanvas) => void>();

const install = () => {
  if (typeof window === "undefined" || window.unframedPanel !== undefined) return;
  window.unframedPanel = {
    receive: (raw) => {
      const decoded = decodeIncoming(typeof raw === "string" ? safeParse(raw) : raw);
      if (decoded._tag === "None") return false;
      for (const listener of [...listeners]) listener(decoded.value);
      return true;
    },
  };
};

const safeParse = (text: string): unknown => {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
};

const pendingCloses = new Map<"parameters" | "generate", ReturnType<typeof setTimeout>>();

const post = (message: CanvasToPanel): void => {
  const handler = window.webkit?.messageHandlers?.[NATIVE_PANEL_HANDLER];
  if (handler === undefined) return;
  handler.postMessage(encodeOutgoing(message));
};

export const sendToPanel = (message: CanvasToPanel): void => {
  if (message.type === "close") {
    clearTimeout(pendingCloses.get(message.panel));
    pendingCloses.set(
      message.panel,
      setTimeout(() => {
        pendingCloses.delete(message.panel);
        post(message);
      }, 0),
    );
    return;
  }
  for (const [panel, timer] of pendingCloses) {
    clearTimeout(timer);
    pendingCloses.delete(panel);
    if (panel !== message.type) post({ type: "close", panel });
  }
  post(message);
};

export const usePanelMessages = (active: boolean, onMessage: (message: PanelToCanvas) => void): void => {
  const latest = useRef(onMessage);
  latest.current = onMessage;
  useEffect(() => {
    if (!active) return;
    install();
    const listener = (message: PanelToCanvas) => latest.current(message);
    listeners.add(listener);
    return () => void listeners.delete(listener);
  }, [active]);
};
