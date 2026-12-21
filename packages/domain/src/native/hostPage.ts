export const NATIVE_HOST_PATH = "/native/host";

export const NATIVE_HOST_HANDLER = "unframed";

interface HostFrame {
  src: string;
  readonly contentWindow: { postMessage(message: unknown, targetOrigin: string): void } | null;
  addEventListener(type: "load", listener: () => void): void;
}

interface HostWindow {
  readonly webkit?: { readonly messageHandlers?: Record<string, { postMessage(message: unknown): void } | undefined> };
  addEventListener(type: "message", listener: (event: { source: unknown; origin: string; data: unknown }) => void): void;
  readonly document: { getElementById(id: string): unknown };
  unframedHost?: unknown;
}

function installHostRelay(win: HostWindow, handlerName: string): void {
  const frame = win.document.getElementById("preview") as HostFrame;
  let origin: string | undefined;
  const toSwift = (message: unknown) => {
    const handler = win.webkit?.messageHandlers?.[handlerName];
    if (handler !== undefined) handler.postMessage(message);
  };
  const toFrame = (message: unknown) => {
    if (origin !== undefined && frame.contentWindow !== null) frame.contentWindow.postMessage(message, origin);
  };
  frame.addEventListener("load", () => {
    toFrame({ type: "unframed:dials:hello" });
    toSwift({ type: "loaded" });
  });
  win.addEventListener("message", (event) => {
    if (origin === undefined || event.origin !== origin || event.source !== frame.contentWindow) return;
    const data = event.data as { type?: unknown } | null;
    if (typeof data !== "object" || data === null) return;
    if (data.type === "unframed:dials") toSwift({ type: "dials", announcement: data });
  });
  win.unframedHost = {
    open: (url: string) => {
      let parsed: URL;
      try {
        parsed = new URL(url);
      } catch {
        return false;
      }
      if (parsed.protocol !== "https:") return false;
      origin = parsed.origin;
      frame.src = parsed.href;
      return true;
    },
    setDials: (values: unknown) => toFrame({ type: "unframed:dials:set", values }),
  };
}

export const nativeHostRelaySource = (): string => `(${installHostRelay.toString()})(window, ${JSON.stringify(NATIVE_HOST_HANDLER)});`;

export const nativeHostPage = (previewOrigin: string): { readonly html: string; readonly csp: string } => ({
  html: [
    "<!doctype html>",
    '<html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">',
    "<style>html,body{margin:0;height:100%;background:#000}iframe{border:0;width:100%;height:100%;display:block}</style>",
    '</head><body><iframe id="preview" sandbox="allow-scripts allow-same-origin" allow="autoplay"></iframe>',
    `<script>${nativeHostRelaySource()}</script>`,
    "</body></html>",
  ].join(""),
  csp: `default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; frame-src ${previewOrigin}; connect-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'`,
});
