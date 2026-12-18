import { describe, expect, it } from "vitest";
import { activityLine, changedFields, emptyTiers, frameChanges, matchesActivity, parseSince, REDACTED, redactActivity, reduceTiers, type TierEvent, type TierState } from "../src/index.ts";

describe("redactActivity", () => {
  it("replaces anything that looks like a key inside a string, and keeps ids, picture keys and plain words", () => {
    const redacted = redactActivity({
      error: "OpenRouter refused sk-or-v1-0123456789abcdef0123456789abcdef0123456789abcdef with 401",
      anthropic: "sk-ant-api03-AbCdEfGhIjKlMnOpQrStUvWxYz012345",
      github: "pushed with ghp_0123456789abcdefghijABCDEFGHIJ012345",
      header: "Authorization: Bearer abc.def-ghi_jkl/mno",
      jwt: "eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.dozjgNryP4J3jVmNHl0w5N_XgL0n3I9PlFUP0THsR8U",
      vercel: "vck_3Fq9ZpLm2Ns8Vx4Rt7Yw1Kj6Hb5Gd0Ce",
      random: "token Xk9mQ2pL7vN4rT8wZ1cF6hJ3bD5gS0aE in the log",
      command: "OPENAI_API_KEY=abc123 STRIPE_SECRET=xyz pnpm dev --port 3000",
      shape: "shape:Ab3xYz",
      picture: "0f2a6c1d9e8b7a6f5e4d3c2b1a0f9e8d7c6b5a49",
      route: "/app/settings?tab=profile",
      reason: "The dev server exited with code 3 before it listened on port 4123.",
    });
    expect(redacted).toEqual({
      error: `OpenRouter refused ${REDACTED} with 401`,
      anthropic: REDACTED,
      github: `pushed with ${REDACTED}`,
      header: `Authorization: Bearer ${REDACTED}`,
      jwt: REDACTED,
      vercel: REDACTED,
      random: `token ${REDACTED} in the log`,
      command: `OPENAI_API_KEY=${REDACTED} STRIPE_SECRET=${REDACTED} pnpm dev --port 3000`,
      shape: "shape:Ab3xYz",
      picture: "0f2a6c1d9e8b7a6f5e4d3c2b1a0f9e8d7c6b5a49",
      route: "/app/settings?tab=profile",
      reason: "The dev server exited with code 3 before it listened on port 4123.",
    });
  });

  it("drops the value of a field named for a secret or for content, and keeps only the names of an environment", () => {
    expect(
      redactActivity({
        apiKey: "anything at all",
        openRouterKey: "short",
        password: "hunter2",
        authorization: "Basic dXNlcjpwYXNz",
        prompt: "a lone red fox in the snow",
        text: "hello agent",
        message: "please fix the header",
        content: "<h1>secret page</h1>",
        args: { runCommand: "pnpm dev" },
        env: { OPENROUTER_API_KEY: "sk-or-v1-zzz", PORT: "3000" },
        hasKey: true,
        count: 3,
        ok: false,
        nothing: null,
      }),
    ).toEqual({
      apiKey: REDACTED,
      openRouterKey: REDACTED,
      password: REDACTED,
      authorization: REDACTED,
      prompt: "[omitted]",
      text: "[omitted]",
      message: "[omitted]",
      content: "[omitted]",
      args: "[omitted]",
      env: ["OPENROUTER_API_KEY", "PORT"],
      hasKey: true,
      count: 3,
      ok: false,
      nothing: null,
    });
  });

  it("redacts inside nested objects and lists, and cuts long strings and long lists", () => {
    const redacted = redactActivity({
      shapes: [{ id: "shape:a", type: "screen", note: "sk-proj-AbCdEfGhIjKlMnOpQrStUvWx" }],
      lines: Array.from({ length: 80 }, (_, index) => `line ${index}`),
      long: "x".repeat(2000),
    });
    expect(redacted.shapes).toEqual([{ id: "shape:a", type: "screen", note: REDACTED }]);
    expect((redacted.lines as string[]).length).toBe(50);
    expect((redacted.long as string).length).toBeLessThanOrEqual(501);
    expect(redacted.long as string).toMatch(/…$/);
  });
});

describe("activityLine", () => {
  it("prints one event as one readable line: time, source, project, kind, then its fields", () => {
    expect(
      activityLine({ at: "2026-12-04T10:15:02.031Z", source: "web", kind: "screen.tier", project: "my-app", window: "w1", shape: "shape:a", from: "warming", to: "live", event: "ready" }),
    ).toBe("2026-12-04 10:15:02.031 web    my-app  screen.tier  window=w1 shape=shape:a from=warming to=live event=ready");
    expect(activityLine({ at: "2026-12-04T10:15:03.000Z", source: "engine", kind: "rpc", method: "instances.start", ms: 812, ok: false, error: "The dev server exited with code 1." })).toBe(
      '2026-12-04 10:15:03.000 engine -  rpc  method=instances.start ms=812 ok=false error="The dev server exited with code 1."',
    );
    expect(activityLine({ at: "2026-12-04T10:15:04.000Z", source: "web", kind: "canvas.selection", project: "p", shapes: [{ id: "shape:a", type: "screen" }] })).toBe(
      '2026-12-04 10:15:04.000 web    p  canvas.selection  shapes=[{"id":"shape:a","type":"screen"}]',
    );
  });
});

describe("parseSince and matchesActivity", () => {
  it("reads seconds, minutes, hours and days, and nothing else", () => {
    expect(parseSince("30s")).toBe(30_000);
    expect(parseSince("10m")).toBe(600_000);
    expect(parseSince("2h")).toBe(7_200_000);
    expect(parseSince("1d")).toBe(86_400_000);
    expect(parseSince("10")).toBeUndefined();
    expect(parseSince("soon")).toBeUndefined();
  });

  it("filters by project, by kind or kind prefix, and by age", () => {
    const now = Date.parse("2026-12-04T10:20:00.000Z");
    const event = { at: "2026-12-04T10:15:00.000Z", source: "engine", kind: "instance.start", project: "my-app" };
    expect(matchesActivity(event, { now })).toBe(true);
    expect(matchesActivity(event, { project: "my-app", now })).toBe(true);
    expect(matchesActivity(event, { project: "other", now })).toBe(false);
    expect(matchesActivity(event, { kind: "instance", now })).toBe(true);
    expect(matchesActivity(event, { kind: "instance.start", now })).toBe(true);
    expect(matchesActivity(event, { kind: "inst", now })).toBe(false);
    expect(matchesActivity(event, { sinceMs: 10 * 60_000, now })).toBe(true);
    expect(matchesActivity(event, { sinceMs: 60_000, now })).toBe(false);
  });
});

describe("frameChanges", () => {
  it("names each Screen whose frame moved between two tier states", () => {
    const run = (events: ReadonlyArray<TierEvent>, from: TierState = emptyTiers()) => events.reduce(reduceTiers, from);
    const viewed = run([{ type: "view", screens: [{ id: "a", width: 600, dpr: 2, near: true, visible: true, upright: true, distance: 0, pictured: true }, { id: "b", width: 600, dpr: 2, near: true, visible: true, upright: true, distance: 10, pictured: true }] }]);
    const warming = run([{ type: "activate", id: "a" }], viewed);
    expect(frameChanges(viewed, warming)).toEqual([{ id: "a", from: "none", to: "warming" }]);
    const live = run([{ type: "ready", id: "a" }], warming);
    expect(frameChanges(warming, live)).toEqual([{ id: "a", from: "warming", to: "live" }]);
    const switched = run([{ type: "activate", id: "b" }], live);
    expect(frameChanges(live, switched)).toEqual([
      { id: "a", from: "live", to: "demoting" },
      { id: "b", from: "none", to: "warming" },
    ]);
    expect(frameChanges(switched, switched)).toEqual([]);
  });
});

describe("changedFields", () => {
  it("names the fields that differ, and every field of a first save", () => {
    expect(changedFields({ runCommand: "pnpm dev", portMode: { mode: "free" }, files: [".env"] }, { runCommand: "pnpm dev", portMode: { mode: "single", port: 3000 }, files: [".env"] })).toEqual(["portMode"]);
    expect(changedFields(null, { runCommand: "pnpm dev", files: [] })).toEqual(["runCommand", "files"]);
  });
});
