import { describe, expect, it } from "vitest";
import { nativeHostPage, nativeHostRelaySource } from "../src/index.ts";

type Listener = (event: { source: unknown; origin: string; data: unknown }) => void;

const stubHost = (withHandler = true) => {
  const toFrame: Array<{ message: any; origin: string }> = [];
  const toSwift: any[] = [];
  const listeners: Listener[] = [];
  const loads: Array<() => void> = [];
  const contentWindow = { postMessage: (message: unknown, origin: string) => toFrame.push({ message, origin }) };
  const frame = { src: "", contentWindow, addEventListener: (_type: string, listener: () => void) => loads.push(listener) };
  const win: any = {
    document: { getElementById: (id: string) => (id === "preview" ? frame : null) },
    addEventListener: (_type: string, listener: Listener) => listeners.push(listener),
    ...(withHandler ? { webkit: { messageHandlers: { unframed: { postMessage: (message: unknown) => toSwift.push(message) } } } } : {}),
  };
  new Function("window", nativeHostRelaySource())(win);
  const fromFrame = (data: unknown, origin: string, source: unknown = contentWindow) => {
    for (const listener of listeners) listener({ source, origin, data });
  };
  const load = () => loads.forEach((listener) => listener());
  return { win, frame, toFrame, toSwift, fromFrame, load };
};

const PREVIEW = "https://studio.tail1.ts.net:8443/t/tok/p/board/card.html";
const ORIGIN = "https://studio.tail1.ts.net:8443";

describe("the iPhone host page", () => {
  it("opens only an https preview and says hello to it once it loads", () => {
    const host = stubHost();
    expect(host.win.unframedHost.open("javascript:alert(1)")).toBe(false);
    expect(host.win.unframedHost.open(PREVIEW)).toBe(true);
    expect(host.frame.src).toBe(PREVIEW);
    host.load();
    expect(host.toFrame).toEqual([{ message: { type: "unframed:dials:hello" }, origin: ORIGIN }]);
    expect(host.toSwift).toEqual([{ type: "loaded" }]);
  });

  it("relays the page's dial announcement to Swift, and only from the preview", () => {
    const host = stubHost();
    host.win.unframedHost.open(PREVIEW);
    const announcement = { type: "unframed:dials", name: "Card", schema: {}, values: { hue: 3 } };
    host.fromFrame(announcement, "https://evil.example");
    host.fromFrame(announcement, ORIGIN, {});
    expect(host.toSwift).toEqual([]);
    host.fromFrame(announcement, ORIGIN);
    expect(host.toSwift).toEqual([{ type: "dials", announcement }]);
  });

  it("sends values from Swift to the preview as a dials set", () => {
    const host = stubHost();
    host.win.unframedHost.open(PREVIEW);
    host.win.unframedHost.setDials({ hue: 9 });
    expect(host.toFrame).toEqual([{ message: { type: "unframed:dials:set", values: { hue: 9 } }, origin: ORIGIN }]);
  });

  it("frames only the preview origin and allows no network", () => {
    const { csp, html } = nativeHostPage(ORIGIN);
    expect(csp).toContain(`frame-src ${ORIGIN};`);
    expect(csp).toContain("connect-src 'none'");
    expect(html).toContain('<iframe id="preview"');
  });
});
