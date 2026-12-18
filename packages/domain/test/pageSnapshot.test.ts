import { runInNewContext } from "node:vm";
import v8 from "node:v8";
import { parseHTML } from "linkedom";
import { describe, expect, it } from "vitest";
import {
  blankPixels,
  captureDigest,
  fontFamilyKey,
  framePart,
  framePartUrl,
  inlineViewportUnits,
  readableCanvases,
  readCanvas,
  renameSelectors,
  rewriteCssUrls,
  rootSelectors,
  scopedFamilyName,
  scopeFontFamilies,
  scopeFontShorthand,
  screenBridgeSource,
  snapshotPage,
  STAND_INS,
  standInSelectors,
} from "../src/index.ts";

describe("viewport units in a page copy", () => {
  it("writes every viewport unit as pixels of the page's own viewport", () => {
    expect(inlineViewportUnits("a{height:100vh;width:50vw;min-height:100dvh;max-width:10svw;top:1lvh}", 1280, 800)).toBe("a{height:800px;width:640px;min-height:800px;max-width:128px;top:8px}");
    expect(inlineViewportUnits("a{width:10vmin;height:10vmax;margin:-2.5vw .5vh 1e1vw}", 1280, 800)).toBe("a{width:80px;height:128px;margin:-32px 4px 128px}");
  });

  it("rounds to two decimals", () => {
    expect(inlineViewportUnits("a{width:33.333vw}", 1000, 700)).toBe("a{width:333.33px}");
    expect(inlineViewportUnits("a{width:calc(100vw - 1px)}", 390, 844)).toBe("a{width:calc(390px - 1px)}");
  });

  it("writes rem as pixels when the page's root font size is given", () => {
    expect(inlineViewportUnits("a{padding:1.5rem 2vw}", 1000, 800, 10)).toBe("a{padding:15px 20px}");
    expect(inlineViewportUnits("a{padding:1.5rem}", 1000, 800)).toBe("a{padding:1.5rem}");
  });

  it("leaves strings, url() and names alone", () => {
    const css = `.h-\\[100vh\\],.w10vw,#a-5vw{content:"50vw";background:url(img-10vw.png) ,url("x 2vh.png");--size-10vw:1px;animation:fade10vh 1s}`;
    expect(inlineViewportUnits(css, 1000, 800)).toBe(css);
    expect(inlineViewportUnits(".\\31 0vw{width:10vw}", 1000, 800)).toBe(".\\31 0vw{width:100px}");
    expect(inlineViewportUnits("/* 10vw */a{width:10vw}", 1000, 800)).toBe("/* 10vw */a{width:100px}");
  });
});

describe("url() references in a page copy", () => {
  const upper = (url: string) => (url.startsWith("data:") ? url : `part:${url.toUpperCase()}`);

  it("rewrites quoted and unquoted references to quoted ones", () => {
    expect(rewriteCssUrls(`a{background:url(a.png),URL( 'b c.png' ),url("d.png")}`, upper)).toBe(`a{background:url("part:A.PNG"),url("part:B C.PNG"),url("part:D.PNG")}`);
  });

  it("unescapes the reference before mapping it and escapes the result", () => {
    const seen: string[] = [];
    expect(
      rewriteCssUrls(`a{b:url("q\\"x.png");c:url(sp\\ ace.png)}`, (url) => {
        seen.push(url);
        return `${url}"`;
      }),
    ).toBe(`a{b:url("q\\"x.png\\"");c:url("sp ace.png\\"")}`);
    expect(seen).toEqual(['q"x.png', "sp ace.png"]);
  });

  it("keeps data: URLs as written unless the map changes them", () => {
    const css = `a{background:url(data:image/svg+xml;utf8,<svg/>)}b{c:url( "data:image/png;base64,AA" )}`;
    expect(rewriteCssUrls(css, (url) => url)).toBe(css);
    expect(rewriteCssUrls(`a{b:url(data:x)}`, () => "uf-part:0")).toBe(`a{b:url("uf-part:0")}`);
  });

  it("leaves url text inside strings, comments and longer names alone", () => {
    const css = `a{content:"url(x.png)";b:myurl(x.png)}/* url(y.png) */`;
    expect(rewriteCssUrls(css, upper)).toBe(css);
  });

  it("rewrites references inside @font-face and image-set", () => {
    expect(rewriteCssUrls(`@font-face{font-family:X;src:url(x.woff2) format("woff2"),url(x.woff)}`, upper)).toBe(`@font-face{font-family:X;src:url("part:X.WOFF2") format("woff2"),url("part:X.WOFF")}`);
  });
});

describe("root selectors in a page copy", () => {
  it("maps :root, html and body type selectors to the copy's wrappers", () => {
    expect(rootSelectors(":root")).toBe("[data-uf-html]");
    expect(rootSelectors("html, body")).toBe("[data-uf-html], [data-uf-body]");
    expect(rootSelectors("html.dark body > main")).toBe("[data-uf-html].dark [data-uf-body] > main");
    expect(rootSelectors(":root[data-theme=dark] .x")).toBe("[data-uf-html][data-theme=dark] .x");
    expect(rootSelectors("HTML BODY")).toBe("[data-uf-html] [data-uf-body]");
    expect(rootSelectors("body+div,html~p")).toBe("[data-uf-body]+div,[data-uf-html]~p");
  });

  it("leaves classes, ids, attributes and longer names that contain them alone", () => {
    for (const selector of [".html", "#body", ".html-x", "[data-x=html]", '[title="body"]', "html-viewer", "x-body", "tbody", ".a\\:html", "div.body-copy", "a:hover", ":rooted"]) expect(rootSelectors(selector)).toBe(selector);
  });

  it("maps type selectors inside :is(), :where(), :not() and :has()", () => {
    expect(rootSelectors(":is(html, body) .x")).toBe(":is([data-uf-html], [data-uf-body]) .x");
    expect(rootSelectors(":where(:root) a")).toBe(":where([data-uf-html]) a");
    expect(rootSelectors("div:not(body > *)")).toBe("div:not([data-uf-body] > *)");
    expect(rootSelectors("html:has(dialog[open]) body")).toBe("[data-uf-html]:has(dialog[open]) [data-uf-body]");
  });

  it("leaves arguments that are not selectors alone", () => {
    expect(rootSelectors("x-y::part(body)")).toBe("x-y::part(body)");
    expect(rootSelectors(":lang(html) p")).toBe(":lang(html) p");
    expect(rootSelectors("html::before")).toBe("[data-uf-html]::before");
  });
});

describe("canvas and video stand-ins in a page copy", () => {
  const CANVAS = ':is(canvas, img:where([data-uf-stand-in="canvas"]))';
  const VIDEO = ':is(video, img:where([data-uf-stand-in="video"]))';

  it("lets the page's canvas and video type selectors match their stand-in pictures, with no change of specificity", () => {
    expect(standInSelectors("canvas")).toBe(CANVAS);
    expect(standInSelectors("canvas.pill, .stage > video")).toBe(`${CANVAS}.pill, .stage > ${VIDEO}`);
    expect(standInSelectors("CANVAS:hover")).toBe(`${CANVAS}:hover`);
    expect(standInSelectors("div:not(canvas) > canvas[data-x]")).toBe(`div:not(${CANVAS}) > ${CANVAS}[data-x]`);
  });

  it("leaves classes, ids, attributes and longer names alone", () => {
    for (const selector of [".canvas", "#video", "[data-kind=canvas]", "canvas-wrap", "x-video", ".a\\:canvas", "html body", ":root"]) expect(standInSelectors(selector)).toBe(selector);
  });

  it("lets the page's iframe type selectors match the stand-in picture of a frame", () => {
    const FRAME = ':is(iframe, img:where([data-uf-stand-in="frame"]))';
    expect(standInSelectors("iframe")).toBe(FRAME);
    expect(standInSelectors(".preview > iframe.page, canvas")).toBe(`.preview > ${FRAME}.page, ${CANVAS}`);
    for (const selector of [".iframe", "iframe-host", "[data-x=iframe]"]) expect(standInSelectors(selector)).toBe(selector);
  });

  it("reads a canvas as blank when every pixel is black with one alpha", () => {
    expect(blankPixels([0, 0, 0, 255, 0, 0, 0, 255])).toBe(true);
    expect(blankPixels([0, 0, 0, 0, 0, 0, 0, 0])).toBe(true);
    expect(blankPixels([0, 0, 0, 255, 0, 0, 0, 0])).toBe(false);
    expect(blankPixels([0, 0, 0, 255, 0, 1, 0, 255])).toBe(false);
    expect(blankPixels([12, 34, 56, 255])).toBe(false);
  });
});

describe("frames in a page copy", () => {
  const pageWindow = (body: string, origins: Readonly<Record<string, string>> = {}): any => {
    const { window, document } = parseHTML(`<!doctype html><html><head></head><body>${body}</body></html>`, { location: { href: "http://127.0.0.1:4101/app/" } } as any);
    const box = { scrollTop: 0, scrollLeft: 0, offsetWidth: 640, offsetHeight: 400, clientWidth: 636, clientHeight: 396 };
    for (const [name, value] of Object.entries(box)) Object.defineProperty((window as any).HTMLElement.prototype, name, { configurable: true, get: () => value });
    Object.defineProperty((window as any).HTMLElement.prototype, "contentWindow", {
      configurable: true,
      get(this: any) {
        const href = origins[this.id];
        if (href === "cross-origin") return { get location(): never { throw new Error("SecurityError") } };
        return href === undefined ? undefined : { location: { href } };
      },
    });
    Object.defineProperty(document, "styleSheets", { configurable: true, value: [] });
    const style = { fontSize: "16px", backgroundColor: "rgb(255, 255, 255)", backgroundImage: "none", objectFit: "fill" };
    return { document, URL, innerWidth: 1280, innerHeight: 800, scrollX: 0, scrollY: 0, getComputedStyle: () => style, matchMedia: () => ({ matches: true }) };
  };
  const snapshot = (body: string, origins: Readonly<Record<string, string>> = {}) =>
    snapshotPage(pageWindow(body, origins), { units: inlineViewportUnits, urls: rewriteCssUrls, selectors: renameSelectors, standIns: STAND_INS, blank: blankPixels, canvas: readCanvas });
  const standIn = (html: string) => /<img[^>]*data-uf-stand-in="frame"[^>]*>/g.exec(html)?.[0];

  it("puts a stand-in picture where a frame was, sized like the frame, keeping its class, style and data attributes", () => {
    const page = snapshot('<iframe id="preview" class="page" style="flex:1" data-kind="page" src="http://127.0.0.1:5173/doc?x=1#top" title="Preview" sandbox="allow-scripts" allow="clipboard-read"></iframe>');
    expect(standIn(page.html)).toBe('<img id="preview" class="page" style="flex:1;box-sizing:border-box;object-fit:fill;width:640px;height:400px" data-kind="page" title="Preview" data-uf-stand-in="frame" src="uf-part:0">');
    expect(page.html).not.toContain("<iframe");
    expect(page.parts).toEqual([framePartUrl({ url: "http://127.0.0.1:5173/doc?x=1#top", w: 636, h: 396 })]);
  });

  it("encodes a frame part as its absolute URL with the frame's inner size, which the engine reads back", () => {
    const page = snapshot('<iframe src="../preview/"></iframe><object data="/report"></object><embed src="https://example.com/widget">');
    expect(page.parts.map(framePart)).toEqual([
      { url: "http://127.0.0.1:4101/preview/", w: 636, h: 396 },
      { url: "http://127.0.0.1:4101/report", w: 636, h: 396 },
      { url: "https://example.com/widget", w: 636, h: 396 },
    ]);
    expect(framePart("uf-frame:300x150:http://a/b#c:d")).toEqual({ url: "http://a/b#c:d", w: 300, h: 150 });
    expect(framePart("http://127.0.0.1/logo.png")).toBeUndefined();
  });

  it("takes a readable frame's own location over its src, and the src when the frame is cross-origin", () => {
    const page = snapshot('<iframe id="moved" src="/start"></iframe><iframe id="cross-origin" src="http://127.0.0.1:5173/"></iframe>', { moved: "http://127.0.0.1:4101/moved?to=2" });
    expect(page.parts.map((url) => framePart(url)?.url)).toEqual(["http://127.0.0.1:4101/moved?to=2", "http://127.0.0.1:5173/"]);
  });

  it("gives frames with no web address an empty one, so the engine stores a placeholder", () => {
    const page = snapshot('<iframe id="doc" srcdoc="<p>hi</p>"></iframe><iframe src=""></iframe><iframe src="about:blank"></iframe><iframe src="blob:http://127.0.0.1:4101/x"></iframe>', { doc: "about:srcdoc" });
    expect(page.parts).toEqual([framePartUrl({ url: "", w: 636, h: 396 })]);
    expect(page.html.match(/data-uf-stand-in="frame"/g)).toHaveLength(4);
  });

  it("never fetches a frame part in the Screen bridge, and hands it on typed as a frame", async () => {
    const win = pageWindow('<img src="/logo.png"><iframe src="http://127.0.0.1:5173/"></iframe>');
    const fetched: string[] = [];
    Object.assign(win, {
      parent: { postMessage: () => undefined },
      location: { origin: "http://127.0.0.1:4101", href: "http://127.0.0.1:4101/app/", pathname: "/app/", search: "", hash: "", ancestorOrigins: ["http://127.0.0.1:8787"] },
      console: { error: () => undefined },
      addEventListener: () => undefined,
      requestAnimationFrame: () => undefined,
      setTimeout,
      clearTimeout,
      fetch: async (url: string) => {
        fetched.push(url);
        throw new Error("offline");
      },
    });
    new Function("window", screenBridgeSource())(win);
    const taken = await win.__unframedSnapshot();
    expect(fetched).toEqual(["http://127.0.0.1:4101/logo.png"]);
    expect(taken.parts).toEqual([
      { url: "http://127.0.0.1:4101/logo.png", type: "", data: null },
      { url: framePartUrl({ url: "http://127.0.0.1:5173/", w: 636, h: 396 }), type: "text/x-uf-frame", data: null },
    ]);
  });
});

describe("the page copy in the Screen bridge", () => {
  const load = (origin: string) => {
    const listeners: Record<string, Array<(event: any) => void>> = {};
    const posted: Array<{ message: any; to: string }> = [];
    const parent = { postMessage: (message: any, to: string) => posted.push({ message, to }) };
    const win: any = {
      parent,
      location: { origin: "http://127.0.0.1:4101", href: "http://127.0.0.1:4101/", pathname: "/", search: "", hash: "", ancestorOrigins: [origin] },
      document: { readyState: "loading", referrer: "", head: { appendChild: () => undefined }, createElement: () => ({ src: "" }), addEventListener: () => undefined, querySelector: () => null },
      console: { error: () => undefined },
      addEventListener: (type: string, listener: (event: any) => void) => (listeners[type] ??= []).push(listener),
      requestAnimationFrame: () => undefined,
    };
    new Function("window", screenBridgeSource())(win);
    return { win, listeners, posted };
  };

  it("offers window.__unframedSnapshot and answers a take only from a loopback parent", async () => {
    const { win, listeners, posted } = load("http://127.0.0.1:8787");
    expect(typeof win.__unframedSnapshot).toBe("function");
    win.__unframedSnapshot = async () => ({ html: "<p>", w: 1, h: 2, parts: [] });
    for (const listener of listeners.message ?? []) listener({ source: win.parent, origin: "https://evil.example", data: { type: "unframed:snapshot:take" } });
    for (const listener of listeners.message ?? []) listener({ source: win.parent, origin: "http://127.0.0.1:8787", data: { type: "unframed:snapshot:take" } });
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(posted.filter((entry) => entry.message.type === "unframed:snapshot")).toEqual([
      { message: { type: "unframed:snapshot", href: "http://127.0.0.1:4101/", final: true, snapshot: { html: "<p>", w: 1, h: 2, parts: [], digest: captureDigest({ html: "<p>", parts: [] }) }, restless: false }, to: "http://127.0.0.1:8787" },
    ]);
  });
});

describe("shadow roots in the Screen bridge", () => {
  const collected = async (roots: Array<WeakRef<object>>): Promise<number> => {
    v8.setFlagsFromString("--expose-gc");
    const collect = runInNewContext("gc") as () => void;
    for (let round = 0; round < 5; round += 1) {
      await new Promise((resolve) => setTimeout(resolve, 10));
      collect();
    }
    return roots.filter((root) => root.deref() === undefined).length;
  };

  it("does not keep a page's removed shadow roots alive", async () => {
    function Element() {}
    Element.prototype.attachShadow = function (this: object) {
      return { host: this };
    };
    const win: any = {
      parent: { postMessage: () => undefined },
      location: { origin: "http://127.0.0.1:4101", href: "http://127.0.0.1:4101/", pathname: "/", search: "", hash: "", ancestorOrigins: ["http://127.0.0.1:8787"] },
      document: { readyState: "loading", referrer: "", head: { appendChild: () => undefined }, createElement: () => ({ src: "" }), addEventListener: () => undefined, querySelector: () => null },
      console: { error: () => undefined },
      addEventListener: () => undefined,
      requestAnimationFrame: () => undefined,
      Element,
    };
    new Function("window", screenBridgeSource())(win);
    const created: Array<WeakRef<object>> = [];
    for (let index = 0; index < 2000; index += 1) created.push(new WeakRef(new (Element as any)().attachShadow({ mode: "open" })));
    expect(await collected(created)).toBe(2000);
  });
});

describe("WebGL canvases in a Screen", () => {
  const canvasWindow = (framed: boolean, webdriver: boolean) => {
    const asked: Array<{ type: string; options: unknown }> = [];
    function Canvas() {}
    Canvas.prototype.getContext = function (type: string, options?: unknown) {
      asked.push({ type, options });
      return { type };
    };
    const win: any = { navigator: { webdriver }, HTMLCanvasElement: Canvas };
    win.parent = framed ? {} : win;
    return { win, asked, canvas: new (Canvas as any)() };
  };

  it("keeps the drawing buffer of every WebGL context in a framed Screen, and leaves other contexts alone", () => {
    const { win, asked, canvas } = canvasWindow(true, false);
    readableCanvases(win);
    canvas.getContext("webgl", { alpha: false });
    canvas.getContext("webgl2");
    canvas.getContext("experimental-webgl", { preserveDrawingBuffer: false, antialias: true });
    canvas.getContext("2d", { alpha: false });
    expect(asked).toEqual([
      { type: "webgl", options: { alpha: false, preserveDrawingBuffer: true } },
      { type: "webgl2", options: { preserveDrawingBuffer: true } },
      { type: "experimental-webgl", options: { preserveDrawingBuffer: true, antialias: true } },
      { type: "2d", options: { alpha: false } },
    ]);
  });

  it("keeps it in a headless capture, and not in the person's own browser tab", () => {
    const headless = canvasWindow(false, true);
    readableCanvases(headless.win);
    headless.canvas.getContext("webgl");
    expect(headless.asked).toEqual([{ type: "webgl", options: { preserveDrawingBuffer: true } }]);
    const tab = canvasWindow(false, false);
    readableCanvases(tab.win);
    tab.canvas.getContext("webgl");
    expect(tab.asked).toEqual([{ type: "webgl", options: undefined }]);
  });

  it("runs first in the bridge, before the app can ask for a context", () => {
    expect(screenBridgeSource().startsWith(`(${readableCanvases.toString()})(window);`)).toBe(true);
  });
});

describe("what a page copy could not keep", () => {
  const pageWindow = (body: string, sheets: unknown[]): any => {
    const { window, document } = parseHTML(`<!doctype html><html><head></head><body>${body}</body></html>`, { location: { href: "http://127.0.0.1:4101/app/" } } as any);
    for (const [name, value] of Object.entries({ scrollTop: 0, scrollLeft: 0, clientWidth: 100, clientHeight: 50 })) Object.defineProperty((window as any).HTMLElement.prototype, name, { configurable: true, get: () => value });
    Object.defineProperty(document, "styleSheets", { configurable: true, value: sheets });
    const style = { fontSize: "16px", backgroundColor: "rgb(255, 255, 255)", backgroundImage: "none", objectFit: "fill" };
    return { document, URL, innerWidth: 1280, innerHeight: 800, scrollX: 0, scrollY: 0, getComputedStyle: () => style, matchMedia: () => ({ matches: true }) };
  };
  const unreadable = (href: string) => ({
    href,
    media: { mediaText: "" },
    get cssRules(): never {
      throw new Error("SecurityError");
    },
  });

  it("lists the stylesheets it could not read and counts the canvases and videos it could not read", () => {
    const sheets = [unreadable("https://fonts.example.com/css?family=Brand"), { href: null, media: { mediaText: "" }, cssRules: [] }, unreadable("https://cdn.example.com/theme.css")];
    const page = snapshotPage(pageWindow('<canvas id="tainted"></canvas><canvas id="fine"></canvas><video src="/clip.mp4"></video>', sheets), {
      units: inlineViewportUnits,
      urls: rewriteCssUrls,
      selectors: renameSelectors,
      standIns: STAND_INS,
      blank: blankPixels,
      canvas: (_win, canvas) => (canvas.id === "tainted" ? undefined : "data:image/png;base64,AAAA"),
    });
    expect(page.lost).toEqual({ sheets: ["https://fonts.example.com/css?family=Brand", "https://cdn.example.com/theme.css"], canvases: 1, videos: 1, frames: 0 });
  });

  it("reports nothing lost for a page it kept whole", () => {
    const page = snapshotPage(pageWindow("<p>Whole</p>", []), { units: inlineViewportUnits, urls: rewriteCssUrls, selectors: renameSelectors, standIns: STAND_INS, blank: blankPixels, canvas: readCanvas });
    expect(page.lost).toEqual({ sheets: [], canvases: 0, videos: 0, frames: 0 });
  });
});

describe("font families in a page copy", () => {
  const scoped = new Map([
    ["-apple-system", "uf1-0"],
    ["brand sans", "uf1-1"],
  ]);

  it("names a family the same whether quoted, escaped or spaced", () => {
    expect(fontFamilyKey('"Brand Sans"')).toBe("brand sans");
    expect(fontFamilyKey("  Brand   Sans ")).toBe("brand sans");
    expect(fontFamilyKey("'Brand\\ Sans'")).toBe("brand sans");
    expect(fontFamilyKey("-apple-system")).toBe("-apple-system");
    expect(fontFamilyKey("var(--x)")).toBeUndefined();
    expect(fontFamilyKey("10px")).toBeUndefined();
  });

  it("renames the families the copy declares and leaves every other one", () => {
    expect(scopeFontFamilies('-apple-system, "Brand Sans", system-ui, sans-serif', scoped)).toBe('"uf1-0", "uf1-1", system-ui, sans-serif');
    expect(scopeFontFamilies("BRAND SANS,serif", scoped)).toBe('"uf1-1",serif');
    expect(scopeFontFamilies("Arial, sans-serif", scoped)).toBe("Arial, sans-serif");
  });

  it("leaves values that only contain a family name inside another function or a string alone", () => {
    for (const value of ["0 0 1px rgba(0, 0, 0, 0.5), 0 2px red", '"Brand Sans, more"', "url(Brand Sans)", "var(--brand)", "var(--brand, Arial) Brand Sans"]) expect(scopeFontFamilies(value, scoped)).toBe(value);
  });

  it("names a scoped family by the family and its faces, so the same font in another copy reuses one name", () => {
    const faces = [' src: url("http://127.0.0.1/parts/a.woff2"); font-weight: 400;', ' src: url("http://127.0.0.1/parts/b.woff2"); font-weight: 700;'];
    const name = scopedFamilyName("brand sans", faces);
    expect(name).toMatch(/^uf-[0-9a-z]+$/);
    expect(scopedFamilyName("brand sans", [...faces])).toBe(name);
    expect(scopedFamilyName("brand serif", faces)).not.toBe(name);
    expect(scopedFamilyName("brand sans", faces.slice(0, 1))).not.toBe(name);
    expect(scopedFamilyName("brand sans", [faces[0]!.replace("a.woff2", "c.woff2"), faces[1]!])).not.toBe(name);
    expect(scopedFamilyName("brand sans", [faces[0]! + faces[1]!])).not.toBe(name);
  });

  it("renames the families the copy declares inside a var() fallback, at any depth", () => {
    expect(scopeFontFamilies("var(--brand, Brand Sans)", scoped)).toBe('var(--brand, "uf1-1")');
    expect(scopeFontFamilies('var(--brand, "Brand Sans", serif), -apple-system', scoped)).toBe('var(--brand, "uf1-1", serif), "uf1-0"');
    expect(scopeFontFamilies("var(--a, var(--b, Brand Sans))", scoped)).toBe('var(--a, var(--b, "uf1-1"))');
    expect(scopeFontFamilies(' VAR( --brand ,"Brand Sans") ', scoped)).toBe(' VAR( --brand ,"uf1-1") ');
  });

  it("renames the families a font shorthand names through a var(), where the family longhand reads empty", () => {
    expect(scopeFontShorthand("italic 700 28px/1.2 var(--display, 'Brand Sans', cursive)", scoped)).toBe('italic 700 28px/1.2 var(--display, "uf1-1", cursive)');
    expect(scopeFontShorthand("var(--weight) 16px 'Brand Sans', -apple-system", scoped)).toBe('var(--weight) 16px "uf1-1", "uf1-0"');
    expect(scopeFontShorthand("var(--font, italic 16px var(--family, Brand Sans, serif))", scoped)).toBe('var(--font, italic 16px var(--family, "uf1-1", serif))');
    expect(scopeFontShorthand("var(--size) Arial, sans-serif", scoped)).toBe("var(--size) Arial, sans-serif");
  });

  it("scopes a deeply nested var() fallback quickly, renaming the outer family and keeping the deep fallback as written", () => {
    const nested = `${"var(--a, ".repeat(1000)}'Brand Sans'${")".repeat(1000)}`;
    const started = performance.now();
    expect(scopeFontShorthand(`16px 'Brand Sans', ${nested}`, scoped)).toBe(`16px "uf1-1", ${nested}`);
    expect(scopeFontFamilies(`'Brand Sans', ${nested}`, scoped)).toBe(`"uf1-1", ${nested}`);
    expect(performance.now() - started).toBeLessThan(1000);
    expect(scopeFontShorthand("var(--a, var(--b, var(--c, 16px 'Brand Sans')))", scoped)).toBe('var(--a, var(--b, var(--c, 16px "uf1-1")))');
  });

  it("reads quotes, escapes and brackets in a font shorthand the same way as in a family list", () => {
    expect(scopeFontShorthand("16px Icon\\' 'Brand Sans'", scoped)).toBe('16px Icon\\\' "uf1-1"');
    expect(scopeFontShorthand("16px 'Brand Sans', \"Brand Sans, more\"", scoped)).toBe('16px "uf1-1", "Brand Sans, more"');
  });
});
