import { describe, expect, it } from "vitest";
import { CAPTURE_MAX_BYTES, captureFits, lostOf, lostDetail, lostSomething, lostWords, NOTHING_LOST, MAX_REQUEST_BYTES, PICTURE_KEY, RecentMap, partExtension, pictureContentType, pictureFile, pictureFileName, picturePartsUrl, pictureUrl, resolvePictureParts, captureDigest, screenSignature, SNAPSHOT_TOTAL_MAX_BYTES } from "../src/index.ts";

const KEY = "0123456789abcdef0123456789abcdef01234567";

describe("picture names", () => {
  it("names a picture's files by key and variant", () => {
    expect(PICTURE_KEY.test(KEY)).toBe(true);
    expect(PICTURE_KEY.test(KEY.toUpperCase())).toBe(false);
    expect(pictureFile(KEY, "w128")).toBe(`${KEY}.w128.png`);
    expect(pictureFile(KEY, "w384")).toBe(`${KEY}.w384.png`);
    expect(pictureFile(KEY, "full")).toBe(`${KEY}.png`);
    expect(pictureFile(KEY, "html")).toBe(`${KEY}.html`);
    expect(pictureUrl("my app", KEY, "w384")).toBe(`/api/pictures/my%20app/${KEY}.w384.png`);
    expect(picturePartsUrl("my app")).toBe("/api/pictures/my%20app/parts/");
  });

  it("accepts only the store's own file names", () => {
    for (const name of [`${KEY}.png`, `${KEY}.w128.png`, `${KEY}.w384.png`, `${KEY}.html`, `parts/${KEY}.woff2`, `parts/${KEY}.svg`, `parts/${KEY}.jpg`]) expect(pictureFileName(name)).toBe(name);
    for (const name of [`${KEY}.w256.png`, `${KEY}.js`, `${KEY.slice(1)}.png`, `parts/${KEY}.html`, `parts/../${KEY}.png`, `signatures/${KEY}`, `../${KEY}.png`, `${KEY.toUpperCase()}.png`, `x/${KEY}.png`]) {
      expect(pictureFileName(name)).toBeUndefined();
    }
  });

  it("serves a stored file under its content type", () => {
    expect(pictureContentType(`${KEY}.html`)).toBe("text/html; charset=utf-8");
    expect(pictureContentType(`${KEY}.w384.png`)).toBe("image/png");
    expect(pictureContentType(`parts/${KEY}.jpg`)).toBe("image/jpeg");
    expect(pictureContentType(`parts/${KEY}.woff2`)).toBe("font/woff2");
    expect(pictureContentType(`parts/${KEY}.constructor`)).toBe("application/octet-stream");
  });

  it("maps a part's content type to its extension", () => {
    expect(partExtension("image/png")).toBe("png");
    expect(partExtension("IMAGE/JPEG")).toBe("jpg");
    expect(partExtension("image/svg+xml; charset=utf-8")).toBe("svg");
    expect(partExtension("application/font-woff2")).toBe("woff2");
    expect(partExtension("font/woff")).toBe("woff");
    expect(partExtension("application/x-font-ttf")).toBe("ttf");
    expect(partExtension("font/otf")).toBe("otf");
    expect(partExtension("text/html")).toBeUndefined();
    expect(partExtension("application/javascript")).toBeUndefined();
    expect(partExtension("constructor")).toBeUndefined();
  });
});

describe("screenSignature", () => {
  const base = { instance: "a1b2c3d4", revision: "3", route: "/app", w: 1280, h: 800 };

  it("gives two Screens with the same state the same signature, whatever the key order", () => {
    const one = screenSignature({ ...base, steps: [{ action: "click", target: { role: "button", name: "Menu" } }], dials: { b: 1, a: { y: 2, x: 1 } } });
    const two = screenSignature({ dials: { a: { x: 1, y: 2 }, b: 1 }, steps: [{ target: { name: "Menu", role: "button" }, action: "click" }], h: 800.2, w: 1279.6, route: "/app", revision: "3", instance: "a1b2c3d4" });
    expect(one).toBe(two);
  });

  it("reads missing steps and mocks as none and missing dials as null", () => {
    expect(screenSignature(base)).toBe(screenSignature({ ...base, steps: [], mocks: [], dials: null }));
    expect(JSON.parse(screenSignature(base))).toEqual({ dials: null, h: 800, instance: "a1b2c3d4", mocks: [], revision: "3", route: "/app", steps: [], w: 1280 });
  });

  it("changes with the revision, the route, the size and the state", () => {
    const signature = screenSignature(base);
    expect(screenSignature({ ...base, revision: "4" })).not.toBe(signature);
    expect(screenSignature({ ...base, route: "/settings" })).not.toBe(signature);
    expect(screenSignature({ ...base, w: 390 })).not.toBe(signature);
    expect(screenSignature({ ...base, mocks: [{ url: "/api/items", fail: true }] })).not.toBe(signature);
    expect(screenSignature({ ...base, dials: { accent: "#f00" } })).not.toBe(signature);
  });
});

describe("resolvePictureParts", () => {
  it("points numbered parts at the stored parts and empties the ones that were not stored", () => {
    const html = '<img src="uf-part:0"><style>a { background: url(uf-part:1) } b { background: url("uf-part:12") }</style>';
    expect(resolvePictureParts(html, [`${KEY}.png`, undefined])).toBe(`<img src="parts/${KEY}.png"><style>a { background: url(data:,) } b { background: url("data:,") }</style>`);
  });
});

describe("what a picture lost", () => {
  it("reads a reported loss from anything a page sends, keeping whole counts and up to twenty distinct stylesheet addresses", () => {
    expect(lostOf(undefined)).toEqual(NOTHING_LOST);
    expect(lostOf("lost")).toEqual(NOTHING_LOST);
    expect(lostOf({ sheets: ["a", "a", 3, "", "x".repeat(3000)], canvases: 2.7, videos: -1, frames: Number.NaN })).toEqual({ sheets: ["a"], canvases: 2, videos: 0, frames: 0 });
    expect(lostOf({ sheets: Array.from({ length: 30 }, (_, index) => `s${index}`) }).sheets).toHaveLength(20);
    expect(lostSomething(NOTHING_LOST)).toBe(false);
    expect(lostSomething({ ...NOTHING_LOST, frames: 1 })).toBe(true);
  });

  it("names what was lost in plain words", () => {
    expect(lostWords(NOTHING_LOST)).toBe("");
    expect(lostWords({ ...NOTHING_LOST, sheets: ["https://cdn.example.com/theme.css?v=2"] })).toBe("This picture is missing 1 stylesheet.");
    expect(lostWords({ sheets: [], canvases: 2, videos: 1, frames: 1 })).toBe("This picture is missing 2 canvases, 1 video and 1 embedded page.");
    expect(lostWords({ sheets: ["https://a.example.com/a.css", "https://b.example.com/b.css"], canvases: 12, videos: 3, frames: 2 })).toBe("This picture is missing 2 stylesheets, 12 canvases, 3 videos and 2 embedded pages.");
  });

  it("adds the stylesheets it could not read after the counts", () => {
    expect(lostDetail(NOTHING_LOST)).toBe("");
    expect(lostDetail({ sheets: [], canvases: 1, videos: 0, frames: 0 })).toBe("This picture is missing 1 canvas.");
    expect(lostDetail({ sheets: ["https://cdn.example.com/theme.css?v=2", "https://fonts.example.com/css2?family=Brand"], canvases: 1, videos: 0, frames: 0 })).toBe("This picture is missing 2 stylesheets and 1 canvas. Stylesheets it could not read: cdn.example.com/theme.css, fonts.example.com/css2.");
  });
});

describe("the digest of a live capture", () => {
  const part = (data: string | null) => ({ url: "data:image/png;base64,x", type: "image/png", data });
  const html = '<img src="uf-part:0">';
  const lost = (canvases: number) => ({ sheets: [], canvases, videos: 0, frames: 0 });

  it("is the same for the same HTML, parts and loss, and differs when any of them changes, so a canvas that changes colour behind the same HTML is a new capture", () => {
    const digest = captureDigest({ html, parts: [part("red")], lost: lost(0) });
    expect(captureDigest({ html, parts: [part("red")], lost: lost(0) })).toBe(digest);
    for (const other of [
      { html, parts: [part("blue")], lost: lost(0) },
      { html, parts: [part(null)], lost: lost(0) },
      { html, parts: [part("null")], lost: lost(0) },
      { html, parts: [{ ...part("red"), url: "http://x/a.png" }], lost: lost(0) },
      { html, parts: [{ ...part("red"), type: "image/jpeg" }], lost: lost(0) },
      { html, parts: [part("red"), part("red")], lost: lost(0) },
      { html: `${html} `, parts: [part("red")], lost: lost(0) },
      { html, parts: [part("red")], lost: lost(1) },
      { html, parts: [part("red")] },
    ]) {
      expect(captureDigest(other)).not.toBe(digest);
    }
  });

  it("tells apart content split differently between the HTML and the parts", () => {
    expect(captureDigest({ html: "ab", parts: [{ url: "c", type: "d", data: "e" }] })).not.toBe(captureDigest({ html: "a", parts: [{ url: "bc", type: "d", data: "e" }] }));
    expect(captureDigest({ html: "", parts: [{ url: "a", type: "b", data: "cd" }] })).not.toBe(captureDigest({ html: "", parts: [{ url: "a", type: "bc", data: "d" }] }));
  });

  it("holds a short string however large the capture, and still tells apart two large captures that differ in one byte", () => {
    const big = "A".repeat(4 * 1_048_576);
    const changed = `${big.slice(0, 2_000_000)}B${big.slice(2_000_001)}`;
    const digest = captureDigest({ html, parts: [part(big)] });
    expect(digest.length).toBeLessThan(64);
    expect(captureDigest({ html, parts: [part(changed)] })).not.toBe(digest);
  });

  it("gives the same digest with a memo of its large parts as without, still sees a large part change at the same length, and keeps only the last capture's large parts", () => {
    const memo = new Map<string, string>();
    const big = "A".repeat(100_000);
    const changed = `${big.slice(0, 50_000)}B${big.slice(50_001)}`;
    const digest = captureDigest({ html, parts: [part(big)] });
    expect(captureDigest({ html, parts: [part(big)] }, memo)).toBe(digest);
    expect(memo.size).toBe(1);
    expect(captureDigest({ html, parts: [part(big)] }, memo)).toBe(digest);
    expect(captureDigest({ html, parts: [part(changed)] }, memo)).not.toBe(digest);
    expect([...memo.keys()]).toEqual([changed]);
    expect(captureDigest({ html, parts: [part("small")] }, memo)).toBe(captureDigest({ html, parts: [part("small")] }));
    expect(memo.size).toBe(0);
  });

  it("runs on its own, as the snapshot bridge injects it into the page", () => {
    const injected = new Function(`return (${captureDigest.toString()});`)() as typeof captureDigest;
    expect(injected({ html, parts: [part("red")], lost: lost(1) })).toBe(captureDigest({ html, parts: [part("red")], lost: lost(1) }));
  });
});

describe("the size of a live capture", () => {
  const sentBytes = (html: string, parts: ReadonlyArray<{ url: string; type: string; data: string | null }>) => new TextEncoder().encode(JSON.stringify({ html, parts })).length;

  it("keeps the budget well under the engine's frame limit, with room for the most parts a page sends", () => {
    expect(CAPTURE_MAX_BYTES).toBeLessThanOrEqual(MAX_REQUEST_BYTES * 0.8);
    const most = [{ url: "http://127.0.0.1/hero.png", type: "image/png", data: "A".repeat(Math.ceil(SNAPSHOT_TOTAL_MAX_BYTES / 3) * 4) }];
    expect(captureFits("<p>page</p>".repeat(100_000), most)).toBe(true);
  });

  it("counts the bytes the capture takes on the wire, escapes and multi-byte text included", () => {
    const html = 'quote " slash \\ newline \n tab \t bell \u0007 é 漢 😀 lone \ud800 end';
    const parts = [{ url: "http://127.0.0.1/ä.png", type: "image/png", data: "QUJD" }, { url: "http://127.0.0.1/gone.png", type: "image/png", data: null }];
    let budget = 0;
    while (!captureFits(html, parts, budget)) budget += 1;
    expect(captureFits(html, parts, budget - 1)).toBe(false);
    expect(budget).toBeGreaterThanOrEqual(sentBytes(html, parts));
    expect(budget - sentBytes(html, parts)).toBeLessThan(2048);
  });

  it("refuses a capture over the budget, from its HTML or from its parts", () => {
    expect(captureFits("x".repeat(CAPTURE_MAX_BYTES), [])).toBe(false);
    expect(captureFits("\u0001".repeat(CAPTURE_MAX_BYTES / 5), [])).toBe(false);
    expect(captureFits("<p>small</p>", [{ url: "http://127.0.0.1/a.png", type: "image/png", data: "A".repeat(CAPTURE_MAX_BYTES) }])).toBe(false);
    expect(captureFits("<p>small</p>", [])).toBe(true);
  });
});

describe("the recent page copies", () => {
  it("keeps at most its limit, dropping the one used longest ago", () => {
    const recent = new RecentMap<string, number>(2);
    recent.set("a", 1).set("b", 2);
    expect(recent.get("a")).toBe(1);
    recent.set("c", 3);
    expect([...recent.keys()]).toEqual(["a", "c"]);
    recent.set("a", 4).set("d", 5);
    expect([...recent.entries()]).toEqual([
      ["a", 4],
      ["d", 5],
    ]);
    expect(recent.get("c")).toBeUndefined();
  });

  it("hands back each value it lets go of, whether evicted, replaced, deleted or cleared", () => {
    const dropped: string[] = [];
    const recent = new RecentMap<string, number>(2, (value, key) => dropped.push(`${key}=${value}`));
    recent.set("a", 1).set("b", 2).set("c", 3);
    expect(dropped).toEqual(["a=1"]);
    recent.set("b", 2);
    expect(dropped).toEqual(["a=1"]);
    recent.set("b", 4);
    expect(dropped).toEqual(["a=1", "b=2"]);
    expect(recent.delete("c")).toBe(true);
    expect(recent.delete("c")).toBe(false);
    recent.clear();
    expect(dropped).toEqual(["a=1", "b=2", "c=3", "b=4"]);
    expect(recent.size).toBe(0);
  });
});
