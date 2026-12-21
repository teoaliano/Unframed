import { existsSync } from "node:fs";
import { readFile, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { startAgentEngine } from "./agent.ts";
import { makeRepo, repoEngineEnv } from "./gitRepos.ts";
import { startEngine, type TestEngine } from "./harness.ts";

type Event = Record<string, unknown> & { at: string; source: string; kind: string };

const logFile = (engine: TestEngine, name = "activity.jsonl") => join(engine.dataDir, "logs", name);

const eventsOf = async (engine: TestEngine, name?: string): Promise<Event[]> => {
  const text = await readFile(logFile(engine, name), "utf8").catch(() => "");
  return text
    .slice(0, text.lastIndexOf("\n") + 1)
    .split("\n")
    .filter((line) => line !== "")
    .map((line) => JSON.parse(line) as Event);
};

const eventually = async (engine: TestEngine, accept: (events: Event[]) => boolean, timeoutMs = 20_000): Promise<Event[]> => {
  const started = Date.now();
  for (;;) {
    const events = await eventsOf(engine);
    if (accept(events)) return events;
    if (Date.now() - started > timeoutMs) throw new Error(`Timed out; the log holds:\n${events.map((event) => JSON.stringify(event)).join("\n")}`);
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
};

const has = (events: Event[], match: Record<string, unknown>) => events.some((event) => Object.entries(match).every(([key, value]) => JSON.stringify(event[key]) === JSON.stringify(value)));

describe("the activity log", () => {
  it("writes one JSON line per RPC: method, project, duration and outcome, never the request or the answer", async () => {
    const engine = await startEngine();
    const rpc = await engine.rpc();
    await rpc.call("projects.create", { name: "Board" });
    await rpc.call("preferences.set", { key: "theme", value: "a lone red fox in the snow" });
    await expect(rpc.call("instances.list", { project: "board" })).rejects.toMatchObject({ code: "bad_request" });

    const events = await eventually(engine, (seen) => seen.some((event) => event.method === "instances.list"));
    const created = events.find((event) => event.kind === "rpc" && event.method === "projects.create")!;
    expect(created).toMatchObject({ source: "engine", kind: "rpc", method: "projects.create", ok: true });
    expect(created.ms).toEqual(expect.any(Number));
    expect(Date.parse(created.at)).not.toBeNaN();
    expect(events.find((event) => event.method === "instances.list")).toMatchObject({ project: "board", ok: false, error: expect.stringMatching(/repository/i) });
    expect(events.find((event) => event.method === "preferences.set")).toMatchObject({ ok: true });
    expect(await readFile(logFile(engine), "utf8")).not.toContain("red fox");
    expect(events.filter((event) => event.kind === "engine.start")).toHaveLength(1);
  });

  it("records what a window sends through activity.record as web events, stamped with the window, and leaves activity.record itself out", async () => {
    const engine = await startEngine();
    const rpc = await engine.rpc();
    const at = new Date().toISOString();
    expect(
      await rpc.call("activity.record", {
        window: "w-1",
        events: [
          { at, kind: "ui.action", project: "my-app", fields: { name: "Reset", target: "shape:a" } },
          { at, kind: "toast.error", fields: { title: "OpenRouter refused sk-or-v1-0123456789abcdef0123456789abcdef with 401", prompt: "a lone red fox", env: { OPENROUTER_API_KEY: "sk-or-v1-x", PORT: "3000" } } },
        ],
      }),
    ).toEqual({});

    const events = await eventually(engine, (seen) => seen.some((event) => event.kind === "toast.error"));
    expect(events.find((event) => event.kind === "ui.action")).toEqual({ at, source: "web", kind: "ui.action", project: "my-app", window: "w-1", name: "Reset", target: "shape:a" });
    expect(events.find((event) => event.kind === "toast.error")).toMatchObject({ source: "web", window: "w-1", title: "OpenRouter refused [redacted] with 401", prompt: "[omitted]", env: ["OPENROUTER_API_KEY", "PORT"] });
    expect(events.some((event) => event.method === "activity.record")).toBe(false);
    expect(await readFile(logFile(engine), "utf8")).not.toContain("sk-or-v1");
  });

  it("stamps a window's event with an ISO time, whatever text its at carries", async () => {
    const engine = await startEngine();
    const rpc = await engine.rpc();
    const before = Date.now();
    const padded = `2020-01-01 10:00:00 GMT (${"x".repeat(5000)})`;
    await rpc.call("activity.record", {
      window: "w",
      events: [
        { at: padded, kind: "ui.padded" },
        { at: "not a time", kind: "ui.invalid" },
      ],
    });
    const events = await eventually(engine, (seen) => seen.some((event) => event.kind === "ui.invalid"));
    expect(Number.isNaN(Date.parse(padded))).toBe(false);
    expect(events.find((event) => event.kind === "ui.padded")?.at).toBe("2020-01-01T10:00:00.000Z");
    const invalid = Date.parse(events.find((event) => event.kind === "ui.invalid")!.at);
    expect(invalid).toBeGreaterThanOrEqual(before);
    expect(events.find((event) => event.kind === "ui.invalid")!.at).toBe(new Date(invalid).toISOString());
    expect(await readFile(logFile(engine), "utf8")).not.toContain("xxxx");
  });

  it("never writes a key the person typed into settings, an error that carries one, or an environment's values", async () => {
    const engine = await startEngine();
    const rpc = await engine.rpc();
    const key = "sk-or-v1-feedfacefeedfacefeedfacefeedfacefeedfacefeedface";
    await rpc.call("settings.update", { key }).catch(() => undefined);
    await rpc.call("activity.record", { window: "w", events: [{ at: new Date().toISOString(), kind: "window.error", fields: { error: `failed: ${key}`, stack: `at fetch (Bearer ${key})` } }] });
    const events = await eventually(engine, (seen) => seen.some((event) => event.kind === "window.error") && seen.some((event) => event.method === "settings.update"));
    const text = await readFile(logFile(engine), "utf8");
    expect(text).not.toContain("feedface");
    expect(events.find((event) => event.kind === "window.error")).toMatchObject({ error: "failed: [redacted]" });
  });

  it("moves the log to activity.1.jsonl once it passes its cap, keeping the newest lines in activity.jsonl", async () => {
    const engine = await startEngine({ env: { UNFRAMED_TEST_ACTIVITY_BYTES: "4000" } });
    const rpc = await engine.rpc();
    for (let batch = 0; batch < 6; batch++) {
      await rpc.call("activity.record", {
        window: "w",
        events: Array.from({ length: 10 }, (_, index) => ({ at: new Date().toISOString(), kind: "ui.action", fields: { name: `Action ${batch}-${index}`, padding: "p".repeat(40) } })),
      });
    }
    await eventually(engine, (seen) => seen.some((event) => event.name === "Action 5-9"));
    expect(existsSync(logFile(engine, "activity.1.jsonl"))).toBe(true);
    expect((await stat(logFile(engine))).size).toBeLessThanOrEqual(4000);
    expect((await stat(logFile(engine, "activity.1.jsonl"))).size).toBeLessThanOrEqual(4000);
    const older = await eventsOf(engine, "activity.1.jsonl");
    expect(older.length).toBeGreaterThan(0);
    expect(older.some((event) => event.name === "Action 5-9")).toBe(false);
  });

  it("reads only the lines written whole, so a read in the middle of an append polls again", async () => {
    const engine = await startEngine();
    const whole = { at: new Date().toISOString(), source: "engine", kind: "ui.action", name: "Whole" };
    await writeFile(logFile(engine, "half.jsonl"), `${JSON.stringify(whole)}\n{"at":"${whole.at}","source":"eng`);
    expect(await eventsOf(engine, "half.jsonl")).toEqual([whole]);
  });

  it("follows an Instance: created, started with its command and port, listening, stopped with the reason, and the demand on it", async () => {
    const root = await makeRepo();
    const engine = await startEngine({ env: await repoEngineEnv() });
    const rpc = await engine.rpc();
    const added = await rpc.call("repositories.add", { path: root });
    const project = added.name;
    const id = added.instance.id;
    await eventually(engine, (seen) => has(seen, { kind: "instance.state", instance: id, to: "stopped" }));
    const live = await rpc.call("instances.start", { project, id });
    await rpc.call("instances.demand", { project, client: "window-1", ids: [id] });
    await rpc.call("instances.stop", { project, id });

    const events = await eventually(engine, (seen) => has(seen, { kind: "instance.stop", instance: id }) && seen.some((event) => event.kind === "instance.demand"));
    expect(events.find((event) => event.kind === "instance.create")).toMatchObject({ source: "engine", project, instance: id, branch: `unframed/${id}` });
    expect(events.find((event) => event.kind === "instance.start")).toMatchObject({ project, instance: id, command: expect.stringContaining("run dev"), port: expect.any(Number) });
    expect(events.find((event) => event.kind === "instance.listening")).toMatchObject({ project, instance: id, port: live.upstreamPort, proxyPort: live.proxyPort });
    expect(events.find((event) => event.kind === "instance.stop")).toMatchObject({ project, instance: id, reason: "requested" });
    expect(events.find((event) => event.kind === "instance.demand")).toMatchObject({ project, added: [id], removed: [], demanded: [id] });
    const states = events.filter((event) => event.kind === "instance.state" && event.instance === id).map((event) => event.to);
    expect(states).toEqual(expect.arrayContaining(["installing", "stopped", "starting", "live"]));
  });

  it("records an Instance whose dev server exits, with its code and the last lines it printed", async () => {
    const root = await makeRepo();
    const engine = await startEngine({ env: await repoEngineEnv({ FAKE_DEV_EXIT_CODE: "3" }) });
    const rpc = await engine.rpc();
    const added = await rpc.call("repositories.add", { path: root });
    await eventually(engine, (seen) => has(seen, { kind: "instance.state", instance: added.instance.id, to: "stopped" }));
    await rpc.call("instances.start", { project: added.name, id: added.instance.id });
    const events = await eventually(engine, (seen) => has(seen, { kind: "instance.state", instance: added.instance.id, to: "failed" }));
    const failed = events.find((event) => event.kind === "instance.state" && event.to === "failed")!;
    expect(failed.error).toMatch(/exited with code 3/);
    expect(failed.lastLines).toEqual(expect.arrayContaining([expect.stringContaining("fake dev server: giving up")]));
    expect(events.find((event) => event.kind === "instance.exit" && event.role === "setup")).toMatchObject({ instance: added.instance.id, code: 0 });
    expect(events.find((event) => event.kind === "instance.exit" && event.role === "run")).toMatchObject({ instance: added.instance.id, code: 3, expected: false });
  });

  it("follows a chat: created, each turn started and finished or failed, and every tool call by name, with no message text", async () => {
    const agent = await startAgentEngine();
    const chatId = await agent.createChat();
    await agent.send(chatId, "what is on the board?");
    await agent.settled(chatId, 1);
    await agent.send(chatId, "break it");
    await agent.settled(chatId, 2);

    const events = await eventually(agent.engine, (seen) => seen.filter((event) => event.kind === "chat.turn.end").length === 2);
    expect(events.find((event) => event.kind === "chat.create")).toMatchObject({ project: "board", chat: chatId, provider: "claude" });
    expect(events.filter((event) => event.kind === "chat.turn.start").map((event) => event.chat)).toEqual([chatId, chatId]);
    expect(events.find((event) => event.kind === "agent.tool")).toMatchObject({ project: "board", chat: chatId, tool: "canvas_read", ok: true, ms: expect.any(Number) });
    const ends = events.filter((event) => event.kind === "chat.turn.end");
    expect(ends[0]).toMatchObject({ chat: chatId, turn: 1, state: "completed" });
    expect(ends[1]).toMatchObject({ chat: chatId, turn: 2, state: "failed", error: expect.any(String) });
    const text = await readFile(logFile(agent.engine), "utf8");
    expect(text).not.toContain("what is on the board");
    expect(text).not.toContain("Three shapes");
  });
});
