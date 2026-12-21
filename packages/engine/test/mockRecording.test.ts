import { existsSync } from "node:fs";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { describe, expect, it } from "vitest";
import { toolResults } from "./agentCanvas.ts";
import { chromeOnMachine as chrome } from "./chrome.ts";
import { git } from "./gitRepos.ts";
import { makeTempDir, rawRequest } from "./harness.ts";
import { liveAgent, stateTurn } from "./repositoryAgent.ts";

if (chrome === undefined) console.log("  mock recording tests in a browser skipped: no Chrome, Chromium, Edge or Brave on this machine");

const WAIT = { timeout: 45_000, polling: 200 };
const SECRETS = ["secret-token-123", "tok-ABC-999", "sess-XYZ-777", "hdr-QRS-555"];

const until = async <A>(read: () => Promise<A>, done: (value: A) => boolean, what: string, timeoutMs = 30_000): Promise<A> => {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const value = await read();
    if (done(value)) return value;
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${what}: ${JSON.stringify(value)}`);
    await new Promise((resolve) => setTimeout(resolve, 150));
  }
};

const browser = async () => {
  const puppeteer = await import("puppeteer-core");
  return puppeteer.launch({ executablePath: chrome!, headless: true, userDataDir: await makeTempDir("unframed-record-chrome-"), args: ["--no-first-run", "--no-default-browser-check"] });
};

describe("recording an Instance's responses without a page", () => {
  it("keeps nothing while no recording is on, refuses another origin unless it was named, and writes nothing on discard", { timeout: 90_000 }, async () => {
    const { agent, proxy } = await liveAgent();
    const post = (exchanges: unknown[]) =>
      rawRequest(proxy, "/__unframed/mocks/record", { method: "POST", body: JSON.stringify(exchanges), headers: { host: `127.0.0.1:${proxy}`, origin: `http://127.0.0.1:${proxy}`, "content-type": "application/json" } });
    const status = () => agent.rpc.call("instances.status", { project: agent.project, id: agent.instance.id });
    expect((await post([{ method: "GET", url: `http://127.0.0.1:${proxy}/api/a`, status: 200, headers: {}, body: "{}" }])).status).toBe(204);
    expect((await status()).recording).toBeNull();

    await expect(agent.rpc.call("instances.recordStart", { project: agent.project, id: agent.instance.id, origins: ["ftp://x"] })).rejects.toMatchObject({ code: "bad_request" });
    const started = await agent.rpc.call("instances.recordStart", { project: agent.project, id: agent.instance.id, origins: ["https://api.example.com"] });
    expect(started.recording).toEqual({ responses: 0, origins: ["https://api.example.com"], otherOrigins: [], otherOriginsMore: 0, file: "recorded.mock.js", full: false });
    expect(await (await fetch(`http://127.0.0.1:${proxy}/__unframed/bridge.js`)).text()).toContain('window.__unframedRecord = {"origins":["https://api.example.com"],"skip":"recorded.mock.js"');
    expect(await (await fetch(`http://127.0.0.1:${proxy}/__unframed/mocks.js`)).text()).toContain('window.__unframedMockFiles.record({"origins":["https://api.example.com"],"skip":"recorded.mock.js"');
    await post([
      { method: "GET", url: `http://127.0.0.1:${proxy}/api/a`, status: 200, headers: { "content-type": "application/json" }, body: "{}" },
      { method: "GET", url: "https://api.example.com/v1/me", status: 200, headers: {}, body: "{}" },
      { method: "GET", url: "https://cdn.example.com/x.json", other: true },
    ]);
    expect((await post([{ method: "GET", url: "/x" }])).status).toBe(204);
    const evil = await rawRequest(proxy, "/__unframed/mocks/record", { method: "POST", body: "[]", headers: { host: `127.0.0.1:${proxy}`, origin: "https://evil.example", "content-type": "text/plain" } });
    expect(evil.status).toBe(403);
    expect((await status()).recording).toMatchObject({ responses: 2, otherOrigins: ["https://cdn.example.com"] });

    const discarded = await agent.rpc.call("instances.recordStop", { project: agent.project, id: agent.instance.id, save: false });
    expect(discarded).toMatchObject({ file: null, responses: 2, otherOrigins: ["https://cdn.example.com"] });
    expect(existsSync(join(agent.instance.worktree, ".unframed/mocks/recorded.mock.js"))).toBe(false);
    expect((await status()).recording).toBeNull();
    expect(await (await fetch(`http://127.0.0.1:${proxy}/__unframed/bridge.js`)).text()).not.toContain("window.__unframedRecord = {");
    expect(await (await fetch(`http://127.0.0.1:${proxy}/__unframed/mocks.js`)).text()).toContain("window.__unframedMockFiles.record(null)");
    await expect(agent.rpc.call("instances.recordStop", { project: agent.project, id: agent.instance.id, save: true })).rejects.toMatchObject({ code: "bad_request", message: expect.stringContaining("not recording") });
  });
  it("saves a recording into no other worktree that tracks the file, leaving that worktree clean", { timeout: 90_000 }, async () => {
    const { agent, proxy } = await liveAgent();
    const other = await agent.rpc.call("instances.create", { project: agent.project, branch: "tracks-recorded" });
    const tracked = "unframed.mock(() => {});\n";
    await mkdir(join(other.worktree, ".unframed/mocks"), { recursive: true });
    await writeFile(join(other.worktree, ".unframed/mocks/recorded.mock.js"), tracked);
    git(other.worktree, "add", "-f", ".unframed/mocks/recorded.mock.js");
    git(other.worktree, "-c", "user.email=test@example.com", "-c", "user.name=Test", "commit", "-qm", "Track a mock");
    await agent.rpc.call("instances.recordStart", { project: agent.project, id: agent.instance.id });
    await rawRequest(proxy, "/__unframed/mocks/record", {
      method: "POST",
      body: JSON.stringify([{ method: "GET", url: `http://127.0.0.1:${proxy}/api/a`, status: 200, headers: { "content-type": "application/json" }, body: '{"name":"Ada"}' }]),
      headers: { host: `127.0.0.1:${proxy}`, origin: `http://127.0.0.1:${proxy}`, "content-type": "application/json" },
    });
    await until(() => agent.rpc.call("instances.status", { project: agent.project, id: agent.instance.id }), (instance) => instance.recording?.responses === 1, "the recorded response");
    const saved = await agent.rpc.call("instances.recordStop", { project: agent.project, id: agent.instance.id, save: true });
    expect(saved).toMatchObject({ file: ".unframed/mocks/recorded.mock.js", responses: 1, copiedInto: [], keptIn: [{ instance: other.id, branch: "tracks-recorded" }] });
    expect(await readFile(join(agent.instance.worktree, ".unframed/mocks/recorded.mock.js"), "utf8")).toContain("Ada");
    expect(await readFile(join(other.worktree, ".unframed/mocks/recorded.mock.js"), "utf8")).toBe(tracked);
    expect(git(other.worktree, "status", "--porcelain")).toBe("");
  });

  it("lists the first other origins a recording meets and counts the rest, however many a page calls", { timeout: 90_000 }, async () => {
    const { agent, proxy } = await liveAgent();
    const origins = Array.from({ length: 1500 }, (_, at) => `https://ad${at}.example.com`);
    await agent.rpc.call("instances.recordStart", { project: agent.project, id: agent.instance.id });
    for (let at = 0; at < origins.length; at += 200)
      await rawRequest(proxy, "/__unframed/mocks/record", {
        method: "POST",
        body: JSON.stringify(origins.slice(at, at + 200).map((origin) => ({ method: "GET", url: `${origin}/pixel.json`, other: true }))),
        headers: { host: `127.0.0.1:${proxy}`, origin: `http://127.0.0.1:${proxy}`, "content-type": "application/json" },
      });
    const recording = (await until(() => agent.rpc.call("instances.status", { project: agent.project, id: agent.instance.id }), (instance) => (instance.recording?.otherOriginsMore ?? 0) > 0, "the counted origins")).recording!;
    expect(recording.otherOrigins).toEqual(origins.slice(0, 20));
    expect(recording.otherOriginsMore).toBe(980);
    const discarded = await agent.rpc.call("instances.recordStop", { project: agent.project, id: agent.instance.id, save: false });
    expect(discarded).toMatchObject({ otherOrigins: origins.slice(0, 20), otherOriginsMore: 980 });
  });

  it("copies a saved recording into another worktree only where the file is missing or is the copy Unframed wrote there, and names the worktrees that keep their own", { timeout: 120_000 }, async () => {
    const { agent, proxy } = await liveAgent();
    const handKept = await agent.rpc.call("instances.create", { project: agent.project, branch: "hand-kept" });
    const copied = await agent.rpc.call("instances.create", { project: agent.project, branch: "copied-before" });
    const file = (worktree: string) => join(worktree, ".unframed/mocks/recorded.mock.js");
    const own = "unframed.mock(({ http }) => { http.get(\"/api/a\", () => ({ name: \"Mine\" })); });\n";
    await mkdir(join(handKept.worktree, ".unframed/mocks"), { recursive: true });
    await writeFile(file(handKept.worktree), own);
    const record = async (name: string) => {
      await agent.rpc.call("instances.recordStart", { project: agent.project, id: agent.instance.id });
      await rawRequest(proxy, "/__unframed/mocks/record", {
        method: "POST",
        body: JSON.stringify([{ method: "GET", url: `http://127.0.0.1:${proxy}/api/a`, status: 200, headers: { "content-type": "application/json" }, body: JSON.stringify({ name }) }]),
        headers: { host: `127.0.0.1:${proxy}`, origin: `http://127.0.0.1:${proxy}`, "content-type": "application/json" },
      });
      await until(() => agent.rpc.call("instances.status", { project: agent.project, id: agent.instance.id }), (instance) => instance.recording?.responses === 1, "the recorded response");
      return agent.rpc.call("instances.recordStop", { project: agent.project, id: agent.instance.id, save: true });
    };

    expect(await record("Ada")).toMatchObject({ copiedInto: [copied.id], keptIn: [{ instance: handKept.id, branch: "hand-kept" }] });
    expect(await readFile(file(handKept.worktree), "utf8")).toBe(own);
    expect(await readFile(file(copied.worktree), "utf8")).toContain("Ada");

    expect(await record("Grace")).toMatchObject({ copiedInto: [copied.id], keptIn: [{ instance: handKept.id, branch: "hand-kept" }] });
    expect(await readFile(file(agent.instance.worktree), "utf8")).toContain("Grace");
    expect(await readFile(file(copied.worktree), "utf8")).toContain("Grace");
    expect(await readFile(file(handKept.worktree), "utf8")).toBe(own);

    const edited = (await readFile(file(copied.worktree), "utf8")).replace("Grace", "Edited by hand");
    await writeFile(file(copied.worktree), edited);
    expect(await record("Linus")).toMatchObject({ copiedInto: [], keptIn: [{ instance: handKept.id, branch: "hand-kept" }, { instance: copied.id, branch: "copied-before" }] });
    expect(await readFile(file(copied.worktree), "utf8")).toBe(edited);
    expect(await readFile(file(agent.instance.worktree), "utf8")).toContain("Linus");
  });

  it("replaces a copy Unframed wrote before it kept hashes, records the copy a new Instance gets, and forgets a removed Instance's copies", { timeout: 120_000 }, async () => {
    const { agent, proxy } = await liveAgent();
    const older = await agent.rpc.call("instances.create", { project: agent.project, branch: "copied-long-ago" });
    const file = (worktree: string) => join(worktree, ".unframed/mocks/recorded.mock.js");
    const db = () => new DatabaseSync(join(agent.engine.dataDir, "output", agent.project, "unframed.sqlite"));
    const copiesOf = (instance: string) => {
      const opened = db();
      try {
        return opened.prepare("SELECT path FROM instance_copies WHERE instance = ?").all(instance).map((row) => row.path);
      } finally {
        opened.close();
      }
    };
    const record = async (name: string) => {
      await agent.rpc.call("instances.recordStart", { project: agent.project, id: agent.instance.id });
      await rawRequest(proxy, "/__unframed/mocks/record", {
        method: "POST",
        body: JSON.stringify([{ method: "GET", url: `http://127.0.0.1:${proxy}/api/a`, status: 200, headers: { "content-type": "application/json" }, body: JSON.stringify({ name }) }]),
        headers: { host: `127.0.0.1:${proxy}`, origin: `http://127.0.0.1:${proxy}`, "content-type": "application/json" },
      });
      await until(() => agent.rpc.call("instances.status", { project: agent.project, id: agent.instance.id }), (instance) => instance.recording?.responses === 1, "the recorded response");
      return agent.rpc.call("instances.recordStop", { project: agent.project, id: agent.instance.id, save: true });
    };

    const setup = db();
    setup.prepare("UPDATE repository SET setup = ? WHERE id = 1").run(JSON.stringify({ setupCommand: "", runCommand: "npm run dev", packageManager: "npm", portMode: { mode: "free" }, files: [], mocks: [], warnings: [] }));
    setup.close();

    expect(await record("Ada")).toMatchObject({ copiedInto: [older.id], keptIn: [] });
    const forgotten = db();
    forgotten.prepare("DELETE FROM instance_copies WHERE instance = ?").run(older.id);
    forgotten.close();
    const later = await agent.rpc.call("instances.create", { project: agent.project, branch: "made-later" });
    expect(await readFile(file(later.worktree), "utf8")).toContain("Ada");
    expect(copiesOf(later.id)).toEqual([".unframed/mocks/recorded.mock.js"]);

    expect(await record("Grace")).toMatchObject({ copiedInto: [older.id, later.id], keptIn: [] });
    expect(await readFile(file(older.worktree), "utf8")).toContain("Grace");
    expect(await readFile(file(later.worktree), "utf8")).toContain("Grace");

    await agent.rpc.call("instances.remove", { project: agent.project, id: later.id });
    expect(copiesOf(later.id)).toEqual([]);
    expect(copiesOf(older.id)).toEqual([".unframed/mocks/recorded.mock.js"]);
  });

  it("refuses to save over a mock file git tracks, leaving it as it was and the recording on", { timeout: 90_000 }, async () => {
    const { agent, proxy } = await liveAgent();
    const worktree = agent.instance.worktree;
    const tracked = "unframed.mock(() => {});\n";
    await mkdir(join(worktree, ".unframed/mocks"), { recursive: true });
    await writeFile(join(worktree, ".unframed/mocks/recorded.mock.js"), tracked);
    git(worktree, "add", "-f", ".unframed/mocks/recorded.mock.js");
    git(worktree, "-c", "user.email=test@example.com", "-c", "user.name=Test", "commit", "-qm", "Track a mock");
    await agent.rpc.call("instances.recordStart", { project: agent.project, id: agent.instance.id });
    await rawRequest(proxy, "/__unframed/mocks/record", {
      method: "POST",
      body: JSON.stringify([{ method: "GET", url: `http://127.0.0.1:${proxy}/api/a`, status: 200, headers: { "content-type": "application/json" }, body: '{"name":"Ada"}' }]),
      headers: { host: `127.0.0.1:${proxy}`, origin: `http://127.0.0.1:${proxy}`, "content-type": "application/json" },
    });
    await until(() => agent.rpc.call("instances.status", { project: agent.project, id: agent.instance.id }), (instance) => instance.recording?.responses === 1, "the recorded response");
    await expect(agent.rpc.call("instances.recordStop", { project: agent.project, id: agent.instance.id, save: true })).rejects.toMatchObject({ code: "bad_request", message: expect.stringContaining("tracked") });
    expect(await readFile(join(worktree, ".unframed/mocks/recorded.mock.js"), "utf8")).toBe(tracked);
    expect((await agent.rpc.call("instances.status", { project: agent.project, id: agent.instance.id })).recording).toMatchObject({ responses: 1 });
  });
});

describe.skipIf(chrome === undefined)("recording an Instance's responses in a page", () => {
  it("records the real backend's answers through the proxy into a mock file with no credentials, out of git and the activity log, that answers the page once the backend is gone", { timeout: 240_000 }, async () => {
    const { agent, proxy } = await liveAgent();
    const other = await agent.rpc.call("instances.create", { project: agent.project, branch: "other" });
    const status = () => agent.rpc.call("instances.status", { project: agent.project, id: agent.instance.id });
    const [start] = toolResults(await stateTurn(agent, [{ name: "mocks_record", input: { action: "start" } }]), "mocks_record");
    expect(start).toMatchObject({ status: "completed", result: { recording: true, file: ".unframed/mocks/recorded.mock.js", origins: [] } });

    const chromium = await browser();
    try {
      const page = await chromium.newPage();
      await page.goto(`http://127.0.0.1:${proxy}/shop`, { waitUntil: "load" });
      await page.waitForFunction("document.getElementById('shop-count').textContent === '2 products' && document.getElementById('shop-price').textContent === '30' && document.getElementById('shop-me').textContent === 'Ada'", undefined, WAIT);
      await page.evaluate("fetch('https://cdn.example.com/missing.json').catch(function () {})");
      await until(status, (instance) => (instance.recording?.responses ?? 0) >= 3, "three recorded responses");

      const [stop] = toolResults(await stateTurn(agent, [{ name: "mocks_record", input: { action: "stop" } }]), "mocks_record");
      expect(stop!.status).toBe("completed");
      expect(stop!.result).toMatchObject({ file: ".unframed/mocks/recorded.mock.js", responses: 3, collections: ["products"], copiedInto: [other.id], left: [] });
      expect(stop!.result.handlers).toEqual(expect.arrayContaining([{ method: "GET", pattern: "/api/products" }, { method: "GET", pattern: "/api/me" }, { method: "GET", pattern: "/api/products/:id" }]));
      expect((await status()).recording).toBeNull();

      const source = await readFile(join(agent.instance.worktree, ".unframed/mocks/recorded.mock.js"), "utf8");
      for (const secret of SECRETS) expect(source).not.toContain(secret);
      expect(source).not.toMatch(/set-cookie|authorization/i);
      expect(source).toContain('"x-total-count":"2"');
      expect(await readFile(join(other.worktree, ".unframed/mocks/recorded.mock.js"), "utf8")).toBe(source);
      expect(git(agent.instance.worktree, "status", "--porcelain")).toBe("");

      const activity = await readFile(join(agent.engine.dataDir, "logs", "activity.jsonl"), "utf8");
      expect(activity).toContain('"mocks.record.stop"');
      for (const text of [...SECRETS, "Lamp", "Chair", "Ada"]) expect(activity).not.toContain(text);

      await writeFile(join(agent.instance.worktree, "backend-down"), "");
      expect(await (await fetch(`http://127.0.0.1:${proxy}/api/products`)).status).toBe(503);
      const replayed = await chromium.newPage();
      await replayed.goto(`http://127.0.0.1:${proxy}/shop`, { waitUntil: "load" });
      await replayed.waitForFunction("document.getElementById('shop-count').textContent === '2 products' && document.getElementById('shop-price').textContent === '30' && document.getElementById('shop-me').textContent === 'Ada'", undefined, WAIT);
      expect(await replayed.evaluate("document.getElementById('shop-names').textContent")).toBe("Lamp, Chair");

      const [again] = toolResults(await stateTurn(agent, [{ name: "mocks_record", input: { action: "start" } }]), "mocks_record");
      expect(again!.status).toBe("completed");
      const during = await chromium.newPage();
      await during.goto(`http://127.0.0.1:${proxy}/shop`, { waitUntil: "load" });
      await during.waitForFunction("document.getElementById('shop-count').textContent === 'Backend down'", undefined, WAIT);
      const [discard] = toolResults(await stateTurn(agent, [{ name: "mocks_record", input: { action: "discard" } }]), "mocks_record");
      expect(discard!.result).toMatchObject({ file: null });
      expect(await readFile(join(agent.instance.worktree, ".unframed/mocks/recorded.mock.js"), "utf8")).toBe(source);
    } finally {
      await chromium.close();
    }
  });
});
