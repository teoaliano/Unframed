import { describe, expect, it } from "vitest";
import {
  credentialHeader,
  keptHeaders,
  mockFileSummary,
  mockReloadSource,
  mockRuntimeSource,
  MOCKS_RECORD_BYTES,
  otherOriginsAdded,
  otherOriginsListed,
  otherOriginsNote,
  RECORD_OTHER_ORIGINS_COUNTED,
  RECORD_OTHER_ORIGINS_LISTED,
  recordSavedMessage,
  RECORD_BODY_CHARS,
  RECORD_KEEP,
  recordedExchanges,
  recordedMockFile,
  recordFileName,
  recordingKept,
  recordOrigins,
  recordConfig,
  recordPrefix,
  RECORDED_ANSWER_CHARS,
  REDACTED,
  type RecordedExchange,
} from "../src/index.ts";

const PAGE = "http://localhost:4100";
const JWT = "eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxIn0.c2lnbmF0dXJl";

const exchange = (method: string, url: string, body: unknown, status = 200, headers: Record<string, string> = { "content-type": "application/json" }): RecordedExchange => ({
  method,
  url,
  status,
  headers,
  body: typeof body === "string" ? body : JSON.stringify(body),
});

const replay = async (source: string, requests: ReadonlyArray<{ readonly method?: string; readonly url: string; readonly body?: unknown }>) => {
  const real: string[] = [];
  const location = { origin: PAGE, href: `${PAGE}/`, search: "", pathname: "/", hash: "", host: "localhost:4100", protocol: "http:" };
  const win: any = {
    location,
    document: { currentScript: null, readyState: "complete" },
    console: { error: (...args: unknown[]) => real.push(`error ${args.join(" ")}`) },
    setTimeout,
    URL,
    Response,
    fetch: async (url: string) => {
      real.push(String(url));
      return new Response("real");
    },
  };
  new Function("window", "console", mockRuntimeSource([{ name: "recorded.mock.js", source }]))(win, win.console);
  const answers: Array<{ readonly status: number; readonly body: unknown }> = [];
  for (const request of requests) {
    const response: Response = await win.fetch(request.url, { method: request.method ?? "GET", ...(request.body === undefined ? {} : { body: JSON.stringify(request.body) }) });
    const text = await response.text();
    let body: unknown = text;
    try {
      body = JSON.parse(text);
    } catch {
      body = text;
    }
    answers.push({ status: response.status, body });
  }
  return { answers, real };
};

describe("recorded headers", () => {
  it("leave out every header that carries a credential and keep the ones a page reads to render", () => {
    for (const name of ["Authorization", "Cookie", "Set-Cookie", "Proxy-Authorization", "X-Api-Key", "X-Auth-Token", "X-CSRF-Token", "X-Session-Id", "WWW-Authenticate", "X-Access-Key", "X-Client-Key"]) expect(credentialHeader(name)).toBe(true);
    expect(
      keptHeaders({
        "Content-Type": "application/json",
        "Set-Cookie": "session=abc",
        Authorization: "Bearer abc",
        "X-Api-Key": "k",
        "X-Total-Count": "12",
        Link: '</api/items?page=2>; rel="next"',
        "Content-Length": "20",
        Date: "today",
        "X-Powered-By": "Express",
        ETag: "1",
      }),
    ).toEqual({ "content-type": "application/json", "x-total-count": "12", link: '</api/items?page=2>; rel="next"' });
  });
});

describe("recorded exchanges", () => {
  it("keep the page's own origin as a path, refuse another origin unless it is named, and drop the query parameters that carry credentials", () => {
    const batch = recordedExchanges(
      [
        { method: "get", url: `${PAGE}/api/items?page=2&api_key=s3cret&token=t&key=AIza1&access_key=a2`, status: 200, headers: { "content-type": "application/json", cookie: "a=b" }, body: "[]" },
        { method: "GET", url: "https://api.example.com/v1/me", status: 200, headers: {}, body: "{}" },
        { method: "GET", url: "https://cdn.example.com/x.json", status: 200, headers: {}, body: "{}" },
        { method: "GET", url: "https://cdn.example.com/y.json", other: true },
        { method: "GET", url: `${PAGE}/__unframed/mocks/log`, status: 204, body: "" },
        { method: "OPTIONS", url: `${PAGE}/api/items`, status: 204, body: "" },
        { method: "GET", url: `${PAGE}/api/broken`, status: 0, body: "" },
        "junk",
      ],
      { pageOrigin: PAGE, origins: ["https://api.example.com"] },
    );
    expect(batch.kept).toEqual([
      { method: "GET", url: "/api/items?page=2", status: 200, headers: { "content-type": "application/json" }, body: "[]" },
      { method: "GET", url: "https://api.example.com/v1/me", status: 200, headers: {}, body: "{}" },
    ]);
    expect(batch.otherOrigins).toEqual(["https://cdn.example.com"]);
    expect(recordedExchanges([{ method: "GET", url: "https://api.example.com/v1/me", status: 200, body: "{}" }], { pageOrigin: PAGE, origins: [] })).toEqual({ kept: [], otherOrigins: ["https://api.example.com"] });
  });

  it("keep no body over the size a response may be captured at", () => {
    const [big] = recordedExchanges([{ method: "GET", url: "/api/big", status: 200, headers: {}, body: "x".repeat(RECORD_BODY_CHARS + 1) }], { pageOrigin: PAGE, origins: [] }).kept;
    expect(big).toEqual({ method: "GET", url: "/api/big", status: 200, headers: {}, body: null, left: "size" });
  });

  it("keep the latest answer for each request and stop at the number a recording holds", () => {
    const first = exchange("GET", "/api/items", [1]);
    const second = exchange("GET", "/api/items", [1, 2]);
    expect(recordingKept([first], [second])).toEqual({ exchanges: [second], full: false });
    const many = Array.from({ length: RECORD_KEEP + 3 }, (_, at) => exchange("GET", `/api/items/${at}`, {}));
    const kept = recordingKept([], many);
    expect(kept.exchanges).toHaveLength(RECORD_KEEP);
    expect(kept.full).toBe(true);
  });

  it("take only http origins and plain mock file names", () => {
    expect(recordOrigins(["https://api.example.com/v1", "https://api.example.com"])).toEqual(["https://api.example.com"]);
    expect(recordOrigins(["file:///etc"])).toEqual({ error: expect.stringContaining("not an http") });
    expect(recordOrigins("x")).toEqual({ error: expect.any(String) });
    expect(recordFileName(undefined)).toBe("recorded.mock.js");
    expect(recordFileName(".unframed/mocks/shop.mock.js")).toBe("shop.mock.js");
    expect(recordFileName("../shop.mock.js")).toEqual({ error: expect.any(String) });
    expect(recordPrefix({ origins: [], file: "recorded.mock.js" })).toContain('"skip":"recorded.mock.js"');
  });
});

describe("a recorded mock file", () => {
  it("answers a list from a Collection, so what the app writes it reads back, with one handler per method and URL pattern", async () => {
    const products = [
      { id: 1, name: "Lamp" },
      { id: 2, name: "Chair" },
    ];
    const file = recordedMockFile(
      [
        exchange("GET", "/api/products", products),
        exchange("GET", "/api/products/1", { id: 1, name: "Lamp", price: 30 }),
        exchange("GET", "/api/products/3", { id: 3, name: "Desk" }),
        exchange("POST", "/api/products", { id: 4, name: "Sofa" }, 201),
        exchange("DELETE", "/api/products/2", "", 204, {}),
        exchange("GET", "/api/me", { name: "Ada" }),
      ],
      { maxBytes: 512_000 },
    );
    expect(file.collections).toEqual(["products"]);
    expect(file.handlers).toEqual([
      { method: "GET", pattern: "/api/products" },
      { method: "POST", pattern: "/api/products" },
      { method: "GET", pattern: "/api/me" },
      { method: "GET", pattern: "/api/products/:id" },
      { method: "DELETE", pattern: "/api/products/:id" },
    ]);
    expect(mockFileSummary("recorded.mock.js", file.source).handlers).toEqual(file.handlers);
    const { answers, real } = await replay(file.source, [
      { url: "/api/products" },
      { url: "/api/products/1" },
      { method: "POST", url: "/api/products", body: { name: "Sofa" } },
      { method: "DELETE", url: "/api/products/2" },
      { url: "/api/products" },
      { url: "/api/products/9" },
      { url: "/api/me" },
    ]);
    expect(real).toEqual([]);
    expect(answers).toEqual([
      { status: 200, body: [{ id: 1, name: "Lamp", price: 30 }, { id: 2, name: "Chair" }, { id: 3, name: "Desk" }] },
      { status: 200, body: { id: 1, name: "Lamp", price: 30 } },
      { status: 201, body: { id: 4, name: "Sofa" } },
      { status: 204, body: "" },
      { status: 200, body: [{ id: 1, name: "Lamp", price: 30 }, { id: 3, name: "Desk" }, { id: 4, name: "Sofa" }] },
      { status: 404, body: "" },
      { status: 200, body: { name: "Ada" } },
    ]);
  });

  it("answers a wrapped list from a Collection and keeps the rest of the wrapper", async () => {
    const file = recordedMockFile([exchange("GET", "/api/orders", { total: 1, orders: [{ id: "a1", sum: 3 }] })], { maxBytes: 512_000 });
    expect(file.collections).toEqual(["orders"]);
    expect((await replay(file.source, [{ url: "/api/orders" }])).answers).toEqual([{ status: 200, body: { total: 1, orders: [{ id: "a1", sum: 3 }] } }]);
  });

  it("answers a list with the headers it was recorded with, such as its total count", async () => {
    const file = recordedMockFile([exchange("GET", "/api/tags", [{ id: 1 }], 200, { "content-type": "application/json", "x-total-count": "1" })], { maxBytes: 512_000 });
    expect(file.collections).toEqual(["tags"]);
    expect(file.source).toContain('reply({ status: 200, headers: {"x-total-count":"1"}, body: tags.all() })');
    expect((await replay(file.source, [{ url: "/api/tags" }])).answers).toEqual([{ status: 200, body: [{ id: 1 }] }]);
  });

  it("answers each recorded URL of one pattern as it was answered, errors and other origins included", async () => {
    const file = recordedMockFile(
      [
        exchange("GET", "/api/users/7/posts", ["seven"]),
        exchange("GET", "/api/users/8/posts", ["eight"]),
        exchange("GET", "/api/search?q=a", ["a"]),
        exchange("GET", "/api/search?q=b", ["b"]),
        exchange("GET", "/api/fail", { error: "down" }, 500),
        exchange("GET", "/api/readme", "hello", 200, { "content-type": "text/plain" }),
        exchange("GET", "https://api.example.com/v1/me", { name: "Ada" }),
        exchange("GET", "/api/ping", "\"pong\""),
        exchange("GET", "/api/nothing", "null"),
      ],
      { maxBytes: 512_000 },
    );
    expect((await replay(file.source, [{ url: "/api/ping" }, { url: "/api/nothing" }])).answers).toEqual([{ status: 200, body: "pong" }, { status: 200, body: null }]);
    expect(file.handlers.map((handler) => handler.pattern)).toEqual(["/api/search", "/api/fail", "/api/readme", "https://api.example.com/v1/me", "/api/ping", "/api/nothing", "/api/users/:id/posts"]);
    const { answers } = await replay(file.source, [{ url: "/api/users/8/posts" }, { url: "/api/users/7/posts" }, { url: "/api/search?q=a" }, { url: "/api/search?q=z" }, { url: "/api/fail" }, { url: "/api/readme" }, { url: "https://api.example.com/v1/me" }]);
    expect(answers).toEqual([
      { status: 200, body: ["eight"] },
      { status: 200, body: ["seven"] },
      { status: 200, body: ["a"] },
      { status: 200, body: ["b"] },
      { status: 500, body: { error: "down" } },
      { status: 200, body: "hello" },
      { status: 200, body: { name: "Ada" } },
    ]);
  });

  it("writes no credential a response carried in its body", () => {
    const file = recordedMockFile([exchange("POST", "/api/login", { user: { name: "Ada", accessToken: "abc123", password: "pw" }, refresh_token: "r1", note: `Bearer ${JWT}`, tokens: 4 })], { maxBytes: 512_000 });
    expect(file.source).not.toContain("abc123");
    expect(file.source).not.toContain("pw\"");
    expect(file.source).not.toContain("r1");
    expect(file.source).not.toContain(JWT);
    expect(file.source).toContain(`"accessToken":"${REDACTED}"`);
    expect(file.source).toContain('"tokens":4');
  });

  it("keeps the first rows of a list over the size a response may be, leaves out any other response over it, and stays under the file's size", () => {
    const rows = Array.from({ length: 4000 }, (_, at) => ({ id: at, name: `Row ${at} ${"x".repeat(40)}` }));
    const file = recordedMockFile(
      [exchange("GET", "/api/rows", rows), exchange("GET", "/api/blob", { text: "y".repeat(RECORDED_ANSWER_CHARS + 10) }), { method: "GET", url: "/logo.png", status: 200, headers: {}, body: null, left: "type" }],
      { maxBytes: 512_000 },
    );
    expect(file.source.length).toBeLessThan(RECORDED_ANSWER_CHARS + 2_000);
    expect(file.left).toEqual([
      { method: "GET", url: "/api/rows", reason: expect.stringContaining("only the first rows") },
      { method: "GET", url: "/api/blob", reason: expect.stringContaining("over the 100 KB") },
      { method: "GET", url: "/logo.png", reason: "the response is not text or JSON" },
    ].sort((a, b) => ["/api/rows", "/api/blob", "/logo.png"].indexOf(a.url) - ["/api/rows", "/api/blob", "/logo.png"].indexOf(b.url)));
    const small = recordedMockFile([exchange("GET", "/api/a", { text: "a".repeat(60_000) }), exchange("GET", "/api/b", { text: "b".repeat(50_000) })], { maxBytes: 80_000 });
    expect(small.handlers).toEqual([{ method: "GET", pattern: "/api/b" }]);
    expect(small.left).toEqual([{ method: "GET", url: "/api/a", reason: expect.stringContaining("mock file would be over") }]);
  });

  it("fits a recording of many large responses into the file without rebuilding it once per response it leaves out", () => {
    const many = Array.from({ length: RECORD_KEEP }, (_, at) => exchange("GET", `/api/item${at}`, { text: String(at % 10).repeat(RECORDED_ANSWER_CHARS - 1_000) }));
    const began = performance.now();
    const file = recordedMockFile(many, { maxBytes: 512_000 });
    expect(performance.now() - began).toBeLessThan(2_000);
    expect(new TextEncoder().encode(file.source).length).toBeLessThanOrEqual(512_000);
    expect(file.responses).toBe(5);
    expect(file.left).toHaveLength(RECORD_KEEP - 5);
    expect(file.left.every((left) => left.reason.includes("mock file would be over"))).toBe(true);
  });

  it("lists a stream of events as left out", () => {
    const file = recordedMockFile([exchange("GET", "/api/a", {}), { method: "GET", url: "/api/events", status: 200, headers: { "content-type": "text/event-stream" }, body: null, left: "stream" }], { maxBytes: 512_000 });
    expect(file.left).toEqual([{ method: "GET", url: "/api/events", reason: expect.stringContaining("a stream that does not end") }]);
    expect(recordedExchanges([{ method: "GET", url: "/api/events", status: 200, headers: {}, left: "stream" }], { pageOrigin: PAGE, origins: [] }).kept).toEqual([{ method: "GET", url: "/api/events", status: 200, headers: {}, body: null, left: "stream" }]);
  });
});

describe("the other origins a recording names", () => {
  it("keeps each origin once, lists the first few and counts the rest, and stops growing at the number it counts", () => {
    const origins = Array.from({ length: 30 }, (_, at) => `https://cdn${at}.example.com`);
    const held = otherOriginsAdded(otherOriginsAdded([], origins.slice(0, 10)), [...origins.slice(5), origins[0]!]);
    expect(held).toEqual(origins);
    expect(otherOriginsAdded(held, origins.slice(0, 3))).toBe(held);
    expect(otherOriginsListed(held)).toEqual({ otherOrigins: origins.slice(0, RECORD_OTHER_ORIGINS_LISTED), otherOriginsMore: 30 - RECORD_OTHER_ORIGINS_LISTED });
    const many = Array.from({ length: RECORD_OTHER_ORIGINS_COUNTED + 50 }, (_, at) => `https://ad${at}.example.com`);
    expect(otherOriginsAdded([], many)).toHaveLength(RECORD_OTHER_ORIGINS_COUNTED);
  });

  it("names the first three, then every listed one with a count of those left out of the list", () => {
    const origins = Array.from({ length: RECORD_OTHER_ORIGINS_LISTED }, (_, at) => `https://cdn${at}.example.com`);
    expect(otherOriginsNote(origins, 10, false)).toBe(`Not recorded, from 30 other origins: ${origins.slice(0, 3).join(", ")} and 27 more. Ask the agent to record an origin you name.`);
    expect(otherOriginsNote(origins, 10, true)).toBe(`Not recorded, from 30 other origins: ${origins.join(", ")} and 10 more, not listed. Ask the agent to record an origin you name.`);
    expect(otherOriginsNote(origins.slice(0, 2), 0, true)).toBe(`Not recorded, from 2 other origins: ${origins.slice(0, 2).join(", ")}. Ask the agent to record an origin you name.`);
  });

  it("says the count is a floor once the engine stops counting, with thousands separated", () => {
    const origins = Array.from({ length: RECORD_OTHER_ORIGINS_LISTED }, (_, at) => `https://cdn${at}.example.com`);
    const more = RECORD_OTHER_ORIGINS_COUNTED - RECORD_OTHER_ORIGINS_LISTED;
    expect(otherOriginsNote(origins, more, false)).toBe(`Not recorded, from 1,000 or more other origins: ${origins.slice(0, 3).join(", ")} and at least 997 more. Ask the agent to record an origin you name.`);
    expect(otherOriginsNote(origins, more, true)).toBe(`Not recorded, from 1,000 or more other origins: ${origins.join(", ")} and at least 980 more, not listed. Ask the agent to record an origin you name.`);
    expect(otherOriginsNote(origins, more - 1, false)).toBe(`Not recorded, from 999 other origins: ${origins.slice(0, 3).join(", ")} and 996 more. Ask the agent to record an origin you name.`);
  });
});

describe("the message after saving a recording", () => {
  it("names each worktree that kept its own file", () => {
    expect(recordSavedMessage({ file: ".unframed/mocks/recorded.mock.js", responses: 3, left: [], keptIn: [] })).toEqual({ title: "Saved 3 responses to .unframed/mocks/recorded.mock.js" });
    expect(recordSavedMessage({ file: ".unframed/mocks/recorded.mock.js", responses: 1, left: [], keptIn: [{ branch: "hand-kept" }] })).toEqual({
      title: "Saved 1 response to .unframed/mocks/recorded.mock.js",
      description: "Kept your own recorded.mock.js in hand-kept.",
    });
    expect(recordSavedMessage({ file: ".unframed/mocks/recorded.mock.js", responses: 2, left: [{ method: "GET", url: "/a", reason: "size" }], keptIn: [{ branch: "a" }, { branch: "b" }, { branch: "c" }] }).description).toBe(
      "1 response was left out or cut to fit the size a mock file may be. Kept your own recorded.mock.js in a, b and c.",
    );
    const many = Array.from({ length: 13 }, (_, at) => ({ branch: `feature/${at}` }));
    expect(recordSavedMessage({ file: ".unframed/mocks/recorded.mock.js", responses: 2, left: [], keptIn: many }).description).toBe("Kept your own recorded.mock.js in feature/0, feature/1, feature/2 and 10 more.");
  });
});

const recordingWindow = (answer: (url: string) => Response, record: Record<string, unknown>) => {
  const posted: string[] = [];
  let copies = 0;
  const location = { origin: PAGE, href: `${PAGE}/`, search: "", pathname: "/", hash: "", host: "localhost:4100", protocol: "http:" };
  const win: any = {
    location,
    document: { currentScript: null, readyState: "complete" },
    console: { error: () => undefined },
    setTimeout,
    clearTimeout,
    URL,
    Response,
    TextDecoder,
    __unframedRecord: record,
    fetch: async (url: string, init?: { body?: string }) => {
      if (String(url) === "/__unframed/mocks/record") {
        posted.push(init!.body!);
        return new Response(null, { status: 204 });
      }
      const response = answer(String(url));
      Object.defineProperty(response, "clone", {
        value: () => {
          copies++;
          return Response.prototype.clone.call(response);
        },
      });
      return response;
    },
  };
  new Function("window", "console", mockRuntimeSource([]))(win, win.console);
  return { win, sent: () => posted.flatMap((body) => JSON.parse(body)), copies: () => copies };
};

const endless = (chunk: string, canceled: { at?: number } = {}) =>
  new ReadableStream({
    pull: async (controller) => {
      await new Promise((resolve) => setTimeout(resolve, 5));
      controller.enqueue(new TextEncoder().encode(chunk));
    },
    cancel: () => {
      canceled.at = Date.now();
    },
  });

describe("the runtime while recording a stream", () => {
  it("never reads the body of a stream of JSON lines", async () => {
    const page = recordingWindow(() => new Response(endless('{"n":1}\n'), { headers: { "content-type": "application/x-ndjson" } }), recordConfig({ origins: [], file: "recorded.mock.js" }));
    await page.win.fetch("/api/feed");
    await new Promise((resolve) => setTimeout(resolve, 400));
    expect(page.sent()).toEqual([{ method: "GET", url: `${PAGE}/api/feed`, status: 200, headers: { "content-type": "application/x-ndjson" }, left: "stream" }]);
    expect(page.copies()).toBe(0);
  });

  it("never copies an answer it will not record, so an endless body of another type is not held", async () => {
    const page = recordingWindow(() => new Response(endless("audio"), { headers: { "content-type": "application/octet-stream" } }), recordConfig({ origins: [], file: "recorded.mock.js" }));
    await page.win.fetch("/api/radio");
    await new Promise((resolve) => setTimeout(resolve, 400));
    expect(page.sent()).toEqual([{ method: "GET", url: `${PAGE}/api/radio`, status: 200, headers: { "content-type": "application/octet-stream" }, left: "type" }]);
    expect(page.copies()).toBe(0);
  });

  it("never copies an answer whose length is over the size a response may be captured at", async () => {
    const page = recordingWindow(() => new Response("x".repeat(2000), { headers: { "content-type": "application/json", "content-length": "2000" } }), { origins: [], skip: "recorded.mock.js", cap: 1000, wait: 60_000 });
    await page.win.fetch("/api/big");
    await new Promise((resolve) => setTimeout(resolve, 400));
    expect(page.sent()).toEqual([{ method: "GET", url: `${PAGE}/api/big`, status: 200, headers: { "content-type": "application/json", "content-length": "2000" }, left: "size" }]);
    expect(page.copies()).toBe(0);
  });

  it("stops reading a text answer with no length that stays open, and lists it as a stream, while the page keeps reading its own", async () => {
    const page = recordingWindow(() => new Response(endless("log line\n"), { headers: { "content-type": "text/plain" } }), { origins: [], skip: "recorded.mock.js", cap: 1_000_000, wait: 100 });
    const response: Response = await page.win.fetch("/api/logs");
    await new Promise((resolve) => setTimeout(resolve, 500));
    expect(page.sent()).toEqual([{ method: "GET", url: `${PAGE}/api/logs`, status: 200, headers: { "content-type": "text/plain" }, left: "stream" }]);
    const reader = response.body!.getReader();
    expect(new TextDecoder().decode((await reader.read()).value)).toContain("log line");
    await reader.cancel();
  });

  it("stops reading an open answer once it passes the size a response may be captured at", async () => {
    const canceled: { at?: number } = {};
    const page = recordingWindow(() => new Response(endless("x".repeat(400), canceled), { headers: { "content-type": "application/json" } }), { origins: [], skip: "recorded.mock.js", cap: 1000, wait: 60_000 });
    const response: Response = await page.win.fetch("/api/big-feed");
    await new Promise((resolve) => setTimeout(resolve, 400));
    expect(page.sent()).toEqual([{ method: "GET", url: `${PAGE}/api/big-feed`, status: 200, headers: { "content-type": "application/json" }, left: "size" }]);
    await response.body!.cancel();
    expect(canceled.at).toBeDefined();
  });

  it("keeps a chunked answer with no length that ends in time", async () => {
    const page = recordingWindow(
      () =>
        new Response(
          new ReadableStream({
            start: (controller) => {
              controller.enqueue(new TextEncoder().encode('{"items":'));
              setTimeout(() => {
                controller.enqueue(new TextEncoder().encode("[1,2]}"));
                controller.close();
              }, 20);
            },
          }),
          { headers: { "content-type": "application/json" } },
        ),
      { origins: [], skip: "recorded.mock.js", cap: 1000, wait: 1000 },
    );
    expect(await (await page.win.fetch("/api/items")).json()).toEqual({ items: [1, 2] });
    await new Promise((resolve) => setTimeout(resolve, 400));
    expect(page.sent()).toEqual([{ method: "GET", url: `${PAGE}/api/items`, status: 200, headers: { "content-type": "application/json" }, body: '{"items":[1,2]}' }]);
  });
});

describe("the runtime while recording", () => {
  it("sends the bodies of real responses from its own origin and named ones, names another origin without its body, and skips the file being recorded", async () => {
    const posted: string[] = [];
    const location = { origin: PAGE, href: `${PAGE}/`, search: "", pathname: "/", hash: "", host: "localhost:4100", protocol: "http:" };
    const win: any = {
      location,
      document: { currentScript: null, readyState: "complete" },
      console: { error: () => undefined },
      setTimeout,
      URL,
      Response,
      __unframedRecord: { origins: ["https://api.example.com"], skip: "recorded.mock.js", cap: 1000 },
      fetch: async (url: string, init?: { body?: string }) => {
        if (String(url) === "/__unframed/mocks/record") {
          posted.push(init!.body!);
          return new Response(null, { status: 204 });
        }
        if (String(url).includes("big")) return new Response("z".repeat(2000), { headers: { "content-type": "text/plain" } });
        if (String(url).includes("logo")) return new Response("png", { headers: { "content-type": "image/png" } });
        return new Response(JSON.stringify({ from: String(url) }), { headers: { "content-type": "application/json", "x-api-key": "k", "x-total-count": "1" } });
      },
    };
    new Function("window", "console", mockRuntimeSource([{ name: "recorded.mock.js", source: 'unframed.mock(({ http }) => { http.get("/api/items", () => ["stale"]); });' }]))(win, win.console);
    expect(await (await win.fetch("/api/items")).json()).toEqual({ from: "/api/items" });
    await win.fetch("https://api.example.com/v1/me");
    await win.fetch("https://other.example.com/x");
    await win.fetch("/api/big");
    await win.fetch("/logo.png");
    await new Promise((resolve) => setTimeout(resolve, 400));
    const sent = posted.flatMap((body) => JSON.parse(body));
    expect(sent).toHaveLength(5);
    expect(sent).toEqual(expect.arrayContaining([
      { method: "GET", url: `${PAGE}/api/items`, status: 200, headers: { "content-type": "application/json", "x-total-count": "1" }, body: JSON.stringify({ from: "/api/items" }) },
      { method: "GET", url: "https://api.example.com/v1/me", status: 200, headers: { "content-type": "application/json", "x-total-count": "1" }, body: JSON.stringify({ from: "https://api.example.com/v1/me" }) },
      { method: "GET", url: "https://other.example.com/x", other: true },
      { method: "GET", url: `${PAGE}/api/big`, status: 200, headers: { "content-type": "text/plain" }, left: "size" },
      { method: "GET", url: `${PAGE}/logo.png`, status: 200, headers: { "content-type": "image/png" }, left: "type" },
    ]));
  });

  it("splits what it sends so no post is over the size the engine reads, and keeps every response", async () => {
    const posted: string[] = [];
    const location = { origin: PAGE, href: `${PAGE}/`, search: "", pathname: "/", hash: "", host: "localhost:4100", protocol: "http:" };
    const win: any = {
      location,
      document: { currentScript: null, readyState: "complete" },
      console: { error: () => undefined },
      setTimeout,
      URL,
      Response,
      TextEncoder,
      __unframedRecord: recordConfig({ origins: [], file: "recorded.mock.js" }),
      fetch: async (url: string, init?: { body?: string }) => {
        if (String(url) === "/__unframed/mocks/record") {
          posted.push(init!.body!);
          return new Response(null, { status: 204 });
        }
        if (String(url).includes("huge-header")) return new Response("{}", { headers: { "content-type": "application/json", "x-note": "h".repeat(MOCKS_RECORD_BYTES) } });
        return new Response(JSON.stringify({ text: "é".repeat(RECORD_BODY_CHARS / 2 - 100) }), { headers: { "content-type": "application/json" } });
      },
    };
    new Function("window", "console", mockRuntimeSource([]))(win, win.console);
    for (let at = 0; at < 10; at++) await win.fetch(`/api/page${at}`);
    await win.fetch("/api/huge-header");
    await new Promise((resolve) => setTimeout(resolve, 600));
    expect(posted.length).toBeGreaterThan(1);
    for (const body of posted) expect(new TextEncoder().encode(body).length).toBeLessThanOrEqual(MOCKS_RECORD_BYTES);
    const sent = posted.flatMap((body) => JSON.parse(body));
    expect(sent.map((item: { url: string }) => item.url)).toEqual([...Array.from({ length: 10 }, (_, at) => `${PAGE}/api/page${at}`), `${PAGE}/api/huge-header`]);
    expect(sent.slice(0, 10).every((item: { body?: string }) => typeof item.body === "string")).toBe(true);
    expect(sent[10]).toEqual({ method: "GET", url: `${PAGE}/api/huge-header`, status: 200, left: "size" });
  });

  it("never reads the body of a stream of events", async () => {
    const posted: string[] = [];
    let copies = 0;
    const location = { origin: PAGE, href: `${PAGE}/`, search: "", pathname: "/", hash: "", host: "localhost:4100", protocol: "http:" };
    const win: any = {
      location,
      document: { currentScript: null, readyState: "complete" },
      console: { error: () => undefined },
      setTimeout,
      URL,
      Response,
      __unframedRecord: recordConfig({ origins: [], file: "recorded.mock.js" }),
      fetch: async (url: string, init?: { body?: string }) => {
        if (String(url) === "/__unframed/mocks/record") {
          posted.push(init!.body!);
          return new Response(null, { status: 204 });
        }
        const stream = new Response(new ReadableStream({ start: (controller) => controller.enqueue(new TextEncoder().encode("data: 1\n\n")) }), { headers: { "content-type": "text/event-stream; charset=utf-8" } });
        Object.defineProperty(stream, "clone", {
          value: () => {
            copies++;
            return Response.prototype.clone.call(stream);
          },
        });
        return stream;
      },
    };
    new Function("window", "console", mockRuntimeSource([]))(win, win.console);
    await win.fetch("/api/events");
    await new Promise((resolve) => setTimeout(resolve, 400));
    expect(posted.flatMap((body) => JSON.parse(body))).toEqual([{ method: "GET", url: `${PAGE}/api/events`, status: 200, headers: { "content-type": "text/event-stream; charset=utf-8" }, left: "stream" }]);
    expect(copies).toBe(0);
  });

  it("stops recording and loads the recorded file in a page that holds a state, once its sources reload", async () => {
    const posted: string[] = [];
    const sockets: any[] = [];
    const recorded = { name: "recorded.mock.js", source: 'unframed.mock(({ http }) => { http.get("/api/items", () => ["saved"]); });' };
    let served = "";
    const location = { origin: PAGE, href: `${PAGE}/`, search: "", pathname: "/", hash: "", host: "localhost:4100", protocol: "http:" };
    const win: any = {
      location,
      document: { currentScript: null, readyState: "complete", createElement: () => ({}), head: { appendChild: () => new Function("window", served)(win) } },
      console: { error: () => undefined },
      setTimeout,
      URL,
      Response,
      WebSocket: function (this: any) {
        sockets.push(this);
      },
      __unframedRestore: { local: {}, session: {} },
      __unframedRecord: recordConfig({ origins: [], file: "recorded.mock.js" }),
      fetch: async (url: string, init?: { body?: string }) => {
        if (String(url) === "/__unframed/mocks/record") {
          posted.push(init!.body!);
          return new Response(null, { status: 204 });
        }
        if (String(url).startsWith("/__unframed/")) return new Response(null, { status: 204 });
        return new Response('["real"]', { headers: { "content-type": "application/json" } });
      },
    };
    new Function("window", "console", mockRuntimeSource([recorded]))(win, win.console);
    expect(await (await win.fetch("/api/items")).json()).toEqual(["real"]);
    await new Promise((resolve) => setTimeout(resolve, 400));
    expect(posted).toHaveLength(1);
    served = mockReloadSource([recorded], undefined);
    sockets[0].onmessage({ data: "changed" });
    expect(win.__unframedMockFiles.recording()).toBeNull();
    expect(await (await win.fetch("/api/items")).json()).toEqual(["saved"]);
    await new Promise((resolve) => setTimeout(resolve, 400));
    expect(posted).toHaveLength(1);
    served = mockReloadSource([recorded], { origins: [], file: "recorded.mock.js" });
    sockets[0].onmessage({ data: "changed" });
    expect(await (await win.fetch("/api/items")).json()).toEqual(["real"]);
  });

  it("sends nothing when no recording is on", async () => {
    const posted: string[] = [];
    const location = { origin: PAGE, href: `${PAGE}/`, search: "", pathname: "/", hash: "", host: "localhost:4100", protocol: "http:" };
    const win: any = {
      location,
      document: { currentScript: null, readyState: "complete" },
      console: { error: () => undefined },
      setTimeout,
      URL,
      Response,
      fetch: async (url: string) => {
        posted.push(String(url));
        return new Response("{}", { headers: { "content-type": "application/json" } });
      },
    };
    new Function("window", "console", mockRuntimeSource([]))(win, win.console);
    await win.fetch("/api/items");
    await new Promise((resolve) => setTimeout(resolve, 400));
    expect(posted.filter((url) => url !== "/__unframed/mocks/log")).toEqual(["/api/items"]);
  });
});
