import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { toolResults } from "./agentCanvas.ts";
import { chromeOnMachine as chrome } from "./chrome.ts";
import { makeTempDir } from "./harness.ts";
import { liveAgent, stateTurn } from "./repositoryAgent.ts";

if (chrome === undefined) console.log("  frozen state tests skipped: no Chrome, Chromium, Edge or Brave on this machine");

const TODOS = `unframed.mock(({ http, data }) => {
  const todos = data("todos", [{ id: 1, title: "Apples" }, { id: 2, title: "Pears" }]);
  http.get("/api/todos", () => todos.all());
  http.post("/api/todos", ({ body }) => todos.insert(body));
});
`;

const NAME = { role: "textbox", name: "Name" };

describe.skipIf(chrome === undefined)("a frozen state", () => {
  it("is refused for a Screen whose saved steps or mocks fail the checks, instead of freezing it without them", { timeout: 60_000 }, async () => {
    const { agent } = await liveAgent();
    await agent.rpc.call("testCanvas.apply", { project: agent.project, change: { put: [{ ...agent.screen, props: { ...agent.screen.props, route: "/app", state: "an empty list", steps: [{ action: "teleport" }], mocks: [{ url: "/api/items", body: [] }] } }], remove: [] }, origin: { kind: "server", id: "test" } });
    const chat = await stateTurn(agent, [{ name: "state_freeze", input: { shapeId: agent.screen.id.replace(/^shape:/, "") } }]);
    const [refused] = toolResults(chat, "state_freeze");
    expect(refused).toMatchObject({ status: "failed", result: { error: expect.stringMatching(/^This Screen's saved state does not hold up, so it is not shown: Step 1: /) } });
    expect((await agent.records()).find((record) => record.id === agent.screen.id).props.steps).toEqual([{ action: "teleport" }]);
  });

  it("keeps the cookies the Screen was signed in with, sets them again with every restored load, and never hands them to the page's script", { timeout: 180_000 }, async () => {
    const { agent, proxy } = await liveAgent();
    await agent.rpc.call("testCanvas.apply", { project: agent.project, change: { put: [{ ...agent.screen, props: { ...agent.screen.props, route: "/login", state: "signed in" } }], remove: [] }, origin: { kind: "server", id: "test" } });
    const chat = await stateTurn(agent, [{ name: "state_freeze", input: { shapeId: agent.screen.id.replace(/^shape:/, "") } }]);
    const [frozen] = toolResults(chat, "state_freeze");
    expect(frozen).toMatchObject({ status: "completed", result: { route: expect.stringMatching(/^\/\?__unframed_restore=s_[0-9a-f]{32}$/), cookies: ["session"] } });
    const id = (frozen!.result.route as string).split("=")[1]!;

    const restored = await fetch(`http://127.0.0.1:${proxy}/whoami?__unframed_restore=${id}`);
    expect(await restored.text()).toContain('<p id="who">session=signed-in</p>');
    expect(restored.headers.getSetCookie()).toEqual(["session=signed-in; Path=/; HttpOnly; SameSite=None; Secure"]);
    expect(await (await fetch(`http://127.0.0.1:${proxy}/whoami`)).text()).toContain('<p id="who">nobody</p>');
    const bridge = await (await fetch(`http://127.0.0.1:${proxy}/__unframed/bridge.js?restore=${id}`)).text();
    expect(bridge).toContain("__unframedRestore =");
    expect(bridge).not.toContain("signed-in");
  });

  it("keeps only the cookies of the Screen it freezes, never ones an earlier freeze left in the headless browser", { timeout: 240_000 }, async () => {
    const { agent } = await liveAgent();
    const freezeAt = async (route: string, state: string) => {
      const now = (await agent.records()).find((record) => record.id === agent.screen.id);
      await agent.rpc.call("testCanvas.apply", { project: agent.project, change: { put: [{ ...now, props: { ...now.props, route, state } }], remove: [] }, origin: { kind: "server", id: "test" } });
      const chat = await stateTurn(agent, [{ name: "state_freeze", input: { shapeId: agent.screen.id.replace(/^shape:/, "") } }]);
      return toolResults(chat, "state_freeze").at(-1);
    };
    expect(await freezeAt("/login", "signed in")).toMatchObject({ status: "completed", result: { cookies: ["session"] } });
    expect(await freezeAt("/", "signed out")).toMatchObject({ status: "completed", result: { cookies: [] } });
  });

  it("saves the rows a Screen wrote and the text typed into it, and restores them before the app boots on every load", { timeout: 180_000 }, async () => {
    const { agent, proxy } = await liveAgent();
    await mkdir(join(agent.instance.worktree, ".unframed/mocks"), { recursive: true });
    await writeFile(join(agent.instance.worktree, ".unframed/mocks/todos.mock.js"), TODOS);
    const screen = agent.screen.id.replace(/^shape:/, "");
    const chat = await stateTurn(agent, [
      {
        name: "screen_state",
        input: {
          shapeId: screen,
          route: "/todos",
          state: "milk added, bread typed",
          steps: [
            { action: "type", target: NAME, text: "Milk" },
            { action: "click", target: { role: "button", name: "Add" } },
            { action: "wait", target: { text: "3 todos" } },
            { action: "type", target: NAME, text: "Bread" },
            { action: "type", target: { role: "textbox", name: "Note" }, text: "Oat" },
          ],
        },
      },
      { name: "state_freeze", input: { shapeId: screen, keep: [9] } },
      { name: "state_freeze", input: { shapeId: screen } },
    ]);
    const [saved] = toolResults(chat, "screen_state");
    expect(saved!.status).toBe("completed");
    const [badKeep, frozen] = toolResults(chat, "state_freeze");
    expect(badKeep).toMatchObject({ status: "failed", result: { error: "keep is a list of step numbers from 1 to 5" } });
    expect(frozen).toMatchObject({ status: "completed", result: { screen, route: expect.stringMatching(/^\/todos\?__unframed_restore=s_[0-9a-f]{32}$/), fields: 2, collections: ["todos"], steps: 0 } });
    const route = frozen!.result.route as string;

    const shown = (await agent.records()).find((record) => record.id === agent.screen.id);
    expect(shown.props).toMatchObject({ route, steps: [], state: "milk added, bread typed" });

    const puppeteer = await import("puppeteer-core");
    const chromium = await puppeteer.launch({ executablePath: chrome!, headless: true, userDataDir: await makeTempDir("unframed-frozen-chrome-") });
    try {
      for (let load = 0; load < 2; load++) {
        const page = await chromium.newPage();
        await page.goto(`http://127.0.0.1:${proxy}${route}`, { waitUntil: "load" });
        await page.waitForFunction("document.getElementById('count').textContent === '3 todos'");
        await page.waitForFunction("document.getElementById('todo-name').value === 'Bread'");
        await page.waitForFunction("document.getElementById('todo-note').value === 'Oat'");
        expect(await page.$$eval("#todos li", (items) => items.map((item) => item.textContent))).toEqual(["Apples", "Pears", "Milk"]);
        expect(await page.evaluate("location.search")).toBe(route.slice("/todos".length));
        await page.close();
      }
      const plain = await chromium.newPage();
      await plain.goto(`http://127.0.0.1:${proxy}/todos`, { waitUntil: "load" });
      await plain.waitForFunction("document.getElementById('count').textContent === '2 todos'");
    } finally {
      await chromium.close();
    }

    const html = await (await fetch(`http://127.0.0.1:${proxy}${route}`)).text();
    const bridge = /<script src="([^"]+)"/.exec(html)![1]!.replaceAll("&amp;", "&");
    expect(bridge).toBe(`/__unframed/bridge.js?restore=${route.split("=")[1]}`);
    const unknown = await (await fetch(`http://127.0.0.1:${proxy}/__unframed/bridge.js?restore=s_${"0".repeat(32)}`)).text();
    expect(unknown).not.toContain("__unframedRestore =");
  });
});
