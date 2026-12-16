import { describe, expect, it } from "vitest";
import { toolResults } from "./agentCanvas.ts";
import { chromeOnMachine as chrome } from "./chrome.ts";
import { makeTempDir } from "./harness.ts";
import { liveAgent, stateTurn, type RepositoryAgent } from "./repositoryAgent.ts";

if (chrome === undefined) console.log("  screen state tests skipped: no Chrome, Chromium, Edge or Brave on this machine");

const EMPTY = { url: "/api/items", body: [] };
const FAILED = { url: "/api/items", fail: true };

const put = (agent: RepositoryAgent, records: any[]) => agent.rpc.call("testCanvas.apply", { project: agent.project, change: { put: records, remove: [] }, origin: { kind: "server", id: "test" } });

const page = async (proxy: number, path: string) => (await fetch(`http://127.0.0.1:${proxy}${path}`)).text();

const bridgeOf = (html: string) => /<script src="(\/__unframed\/bridge\.js[^"]*)"/.exec(html)?.[1];

const stateOf = (html: string) => {
  const block = /<script type="application\/json" id="__unframed_state">([^<]*)<\/script>/.exec(html)?.[1];
  return block === undefined ? undefined : JSON.parse(block);
};

describe("a Screen's mocks reach its page through a per-load token", () => {
  it("issues a token per Screen that the proxy turns into that Screen's mocks inlined with the bridge, once, and keeps the token from the dev server", { timeout: 60_000 }, async () => {
    const { agent, proxy } = await liveAgent();
    const steps = [{ action: "click", target: { role: "button", name: "Menu" } }];
    await put(agent, [
      { ...agent.screen, props: { ...agent.screen.props, route: "/app", mocks: [EMPTY], steps, state: "an empty list" } },
      { ...agent.screen, id: "shape:failing", props: { ...agent.screen.props, route: "/app", mocks: [FAILED], state: "a failed list" } },
      { ...agent.screen, id: "shape:plain", props: { ...agent.screen.props } },
    ]);
    const records = await agent.records();
    const token = async (shapeId: string) => {
      const props = records.find((record) => record.id === shapeId).props;
      return (await agent.rpc.call("screens.stateToken", { project: agent.project, instance: props.instance, steps: props.steps ?? [], mocks: props.mocks ?? [] })).token;
    };
    const first = await token(agent.screen.id);
    const failing = await token("shape:failing");
    expect(first).toEqual(expect.any(String));
    expect(failing).not.toBe(first);
    expect(await token("shape:plain")).toBeNull();
    await expect(agent.rpc.call("screens.stateToken", { project: agent.project, instance: agent.instance.id, steps: [{ action: "teleport" }], mocks: [EMPTY] })).rejects.toMatchObject({
      code: "bad_request",
      message: expect.stringMatching(/^This Screen's saved state does not hold up, so it is not shown: Step 1: /),
      details: { reason: "broken-state" },
    });
    await expect(agent.rpc.call("screens.stateToken", { project: agent.project, instance: agent.instance.id, steps, mocks: [{ url: 7 }] })).rejects.toMatchObject({ code: "bad_request", details: { reason: "broken-state" } });

    const html = await page(proxy, `/settings?tab=2&__unframed_state=${first}`);
    expect(html).toContain('<p id="search">?tab=2</p>');
    expect(stateOf(html)).toEqual({ steps, mocks: [{ url: "/api/items", status: 200, headers: { "content-type": "application/json" }, body: "[]", delay: 0 }] });
    expect(html).toContain('<script type="application/json" id="__unframed_state">');
    expect(bridgeOf(html)).toBe("/__unframed/bridge.js");
    const script = await page(proxy, "/__unframed/bridge.js");
    expect(script).not.toContain("__unframedScreenState = {");
    expect(script.startsWith("(function readStateBlock(")).toBe(true);

    const again = await page(proxy, `/app?__unframed_state=${first}`);
    expect(stateOf(again)).toBeUndefined();
    expect(bridgeOf(again)).toBe("/__unframed/bridge.js");

    expect(stateOf(await page(proxy, `/app?__unframed_state=${failing}`))).toEqual({ steps: [], mocks: [{ url: "/api/items", fail: true }] });
  });

  it("keeps a mock body that closes a script inside the state's data block", { timeout: 60_000 }, async () => {
    const { agent, proxy } = await liveAgent();
    const body = '</script><script>window.planted = 1</script><!--';
    const { token } = await agent.rpc.call("screens.stateToken", { project: agent.project, instance: agent.instance.id, steps: [], mocks: [{ url: "/api/items", body }] });
    const html = await page(proxy, `/app?__unframed_state=${token}`);
    expect(html).not.toContain("<script>window.planted = 1</script>");
    expect(html.match(/<script type="application\/json" id="__unframed_state">[^<]*<\/script><script src="\/__unframed\/bridge\.js"><\/script>/)).not.toBeNull();
    expect(stateOf(html)).toMatchObject({ mocks: [{ url: "/api/items", body }] });
  });

  it("carries a state token across a redirect inside the app, and never to another site", { timeout: 60_000 }, async () => {
    const { agent, proxy } = await liveAgent();
    const tokenFor = async () => (await agent.rpc.call("screens.stateToken", { project: agent.project, instance: agent.instance.id, steps: [], mocks: [FAILED] })).token as string;
    const redirect = async (path: string) => (await fetch(`http://127.0.0.1:${proxy}${path}`, { redirect: "manual" })).headers.get("location");

    const relative = await tokenFor();
    expect(await redirect(`/go-app?__unframed_state=${relative}`)).toBe(`/app?from=go&__unframed_state=${relative}`);
    expect(stateOf(await page(proxy, `/go-app?__unframed_state=${relative}`))).toEqual({ steps: [], mocks: [FAILED] });

    const absolute = await tokenFor();
    expect(await redirect(`/login?__unframed_state=${absolute}`)).toBe(`http://127.0.0.1:${proxy}/?__unframed_state=${absolute}`);

    const away = await tokenFor();
    expect(await redirect(`/go-away?__unframed_state=${away}`)).toBe("https://example.com/elsewhere");
  });

  it("carries a frozen state's restore id across a redirect inside the app, with or without a token, and never to another site", { timeout: 60_000 }, async () => {
    const { agent, proxy } = await liveAgent();
    const restore = `__unframed_restore=s_${"a".repeat(32)}`;
    const redirect = async (path: string) => (await fetch(`http://127.0.0.1:${proxy}${path}`, { redirect: "manual" })).headers.get("location");
    expect(await redirect(`/go-app?${restore}`)).toBe(`/app?from=go&${restore}`);
    const { token } = await agent.rpc.call("screens.stateToken", { project: agent.project, instance: agent.instance.id, steps: [], mocks: [FAILED] });
    expect(await redirect(`/go-app?__unframed_state=${token}&${restore}`)).toBe(`/app?from=go&__unframed_state=${token}&${restore}`);
    expect(stateOf(await page(proxy, `/go-app?__unframed_state=${token}&${restore}`))).toEqual({ steps: [], mocks: [FAILED] });
    expect(await redirect(`/go-away?${restore}`)).toBe("https://example.com/elsewhere");
  });
});

describe("a Screen state's seed", () => {
  it("sends its cookies with the page's own request and sets them for the app, hands its localStorage keys to the bridge, and is refused when malformed", { timeout: 60_000 }, async () => {
    const { agent, proxy } = await liveAgent();
    const seed = { local: { theme: "dark" }, cookies: { session: "seeded", theme: "dark" } };
    const { token } = await agent.rpc.call("screens.stateToken", { project: agent.project, instance: agent.instance.id, steps: [], mocks: [], seed });
    expect(token).toEqual(expect.any(String));
    const answer = await fetch(`http://127.0.0.1:${proxy}/whoami?__unframed_state=${token}`, { headers: { cookie: "session=old; other=kept" } });
    const html = await answer.text();
    expect(html).toContain('<p id="who">other=kept; session=seeded; theme=dark</p>');
    expect(answer.headers.getSetCookie()).toEqual(["session=seeded; Path=/; SameSite=None; Secure", "theme=dark; Path=/; SameSite=None; Secure"]);
    expect(stateOf(html)).toEqual({ steps: [], mocks: [], seed });

    const plain = await fetch(`http://127.0.0.1:${proxy}/whoami`);
    expect(await plain.text()).toContain('<p id="who">nobody</p>');
    expect(plain.headers.getSetCookie()).toEqual([]);

    await expect(agent.rpc.call("screens.stateToken", { project: agent.project, instance: agent.instance.id, steps: [], mocks: [], seed: { cookies: { "bad name": "x" } } })).rejects.toMatchObject({
      code: "bad_request",
      message: expect.stringMatching(/^This Screen's saved state does not hold up, so it is not shown: The cookie "bad name" /),
      details: { reason: "broken-state" },
    });
  });
});

const MENU = { action: "click", target: { role: "button", name: "Menu" } };

describe.skipIf(chrome === undefined)("the screen_state tool", () => {
  it("proves states headlessly against the Instance and saves them: a click that opens a menu, a typed search, an empty list and a failed list", { timeout: 150_000 }, async () => {
    const { agent } = await liveAgent();
    const screen = agent.screen.id.replace(/^shape:/, "");
    const chat = await stateTurn(agent, [
      { name: "screen_state", input: { shapeId: screen, route: "/app", steps: [MENU, { action: "type", target: { role: "textbox", name: "Search" }, text: "pears" }], state: "the menu open while searching" } },
      { name: "screen_state", input: { shapeId: screen, route: "/app", steps: [{ action: "wait", target: { text: "No items yet" } }], mocks: [EMPTY], state: "an empty list", newScreen: true } },
      { name: "screen_state", input: { shapeId: screen, route: "/app", steps: [{ action: "wait", target: { text: "Could not load items" } }], mocks: [FAILED], state: "a failed list", newScreen: true } },
      { name: "screen_state", input: { shapeId: screen, route: "/app", steps: [{ action: "wait", target: { text: "No items yet" } }], state: "an empty list without a mock" } },
      { name: "canvas_read", input: {} },
    ]);
    const [read] = toolResults(chat, "canvas_read");
    expect(read!.result.shapes.find((shape: any) => shape.id === screen)).toMatchObject({ kind: "screen", route: "/app", state: "the menu open while searching", steps: [MENU, expect.any(Object)] });
    const [menu, empty, failed, unmocked] = toolResults(chat, "screen_state");
    expect(menu).toMatchObject({ status: "completed", result: { screen, route: "/app", state: "the menu open while searching" } });
    expect(empty).toMatchObject({ status: "completed", result: { route: "/app", state: "an empty list" } });
    expect(failed).toMatchObject({ status: "completed", result: { route: "/app", state: "a failed list" } });
    expect(unmocked).toMatchObject({ status: "failed", result: { error: 'Step 1, wait for "No items yet", failed: nothing matched "No items yet" within 5 seconds of the page going quiet', step: 1 } });

    const records = await agent.records();
    const shown = records.find((record) => record.id === agent.screen.id);
    expect(shown.props).toMatchObject({ route: "/app", state: "the menu open while searching", steps: [MENU, { action: "type", target: { role: "textbox", name: "Search" }, text: "pears" }], mocks: [] });
    const added = records.filter((record) => record.type === "screen" && record.id !== agent.screen.id);
    expect(added.map((record) => record.props.state).sort()).toEqual(["a failed list", "an empty list"]);
    for (const record of added) expect(record.props).toMatchObject({ instance: agent.instance.id, w: agent.screen.props.w, h: agent.screen.props.h });
    expect(added.find((record) => record.props.state === "a failed list").props.mocks).toEqual([{ url: "/api/items", fail: true }]);
  });

  it("proves each state with only its own cookies, never ones an earlier proof left in the headless browser", { timeout: 150_000 }, async () => {
    const { agent } = await liveAgent();
    const screen = agent.screen.id.replace(/^shape:/, "");
    const wait = [{ action: "wait", target: { text: "session=seeded" } }];
    const chat = await stateTurn(agent, [
      { name: "screen_state", input: { shapeId: screen, route: "/whoami", steps: wait, seed: { cookies: { session: "seeded", theme: "dark" } }, state: "signed in" } },
      { name: "screen_state", input: { shapeId: screen, route: "/whoami", steps: wait, seed: { cookies: { theme: "dark" } }, state: "signed in without a session", newScreen: true } },
    ]);
    const [seeded, unseeded] = toolResults(chat, "screen_state");
    expect(seeded).toMatchObject({ status: "completed" });
    expect(unseeded).toMatchObject({ status: "failed", result: { step: 1 } });
  });

  it("proves a state that only shows with a seeded cookie, saves the seed, and writes its localStorage keys before the app runs", { timeout: 150_000 }, async () => {
    const { agent, proxy } = await liveAgent();
    const screen = agent.screen.id.replace(/^shape:/, "");
    const seed = { local: { theme: "dark" }, cookies: { session: "seeded", theme: "dark" } };
    const wait = [{ action: "wait", target: { text: "session=seeded" } }];
    const chat = await stateTurn(agent, [
      { name: "screen_state", input: { shapeId: screen, route: "/whoami", steps: wait, seed, state: "signed in" } },
      { name: "screen_state", input: { shapeId: screen, route: "/whoami", seed: { cookies: { session: "a b" } }, state: "a broken seed" } },
    ]);
    const [seeded, broken] = toolResults(chat, "screen_state");
    expect(seeded).toMatchObject({ status: "completed", result: { screen, route: "/whoami", state: "signed in" } });
    expect(broken).toMatchObject({ status: "failed", result: { error: expect.stringMatching(/^The cookie "session" /) } });
    expect((await agent.records()).find((record) => record.id === agent.screen.id).props).toMatchObject({ route: "/whoami", state: "signed in", steps: wait, mocks: [], seed });

    const { token } = await agent.rpc.call("screens.stateToken", { project: agent.project, instance: agent.instance.id, steps: [], mocks: [], seed: { local: { theme: "dark", "user:1": '{"name":"Ada"}' } } });
    const puppeteer = await import("puppeteer-core");
    const chromium = await puppeteer.launch({ executablePath: chrome!, headless: true, userDataDir: await makeTempDir("unframed-seed-chrome-") });
    try {
      const page = await chromium.newPage();
      await page.evaluateOnNewDocument("window.__seenAtBoot = undefined; document.addEventListener('readystatechange', () => { if (window.__seenAtBoot === undefined) window.__seenAtBoot = localStorage.getItem('theme'); });");
      await page.goto(`http://127.0.0.1:${proxy}/app?__unframed_state=${token}`, { waitUntil: "load" });
      expect(await page.evaluate("[localStorage.getItem('theme'), localStorage.getItem('user:1'), window.__seenAtBoot]")).toEqual(["dark", '{"name":"Ada"}', "dark"]);
    } finally {
      await chromium.close();
    }
  });
});
