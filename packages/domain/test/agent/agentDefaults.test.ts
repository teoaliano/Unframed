import { describe, expect, it } from "vitest";
import { agentDefaultsOf, defaultEffortOf, defaultModelOf, withDefaultEffort, type ModelRow } from "../../src/index.ts";

const opus: ModelRow = { id: "opus", name: "Opus", description: "", efforts: ["low", "medium", "high", "xhigh", "max"], legacy: false };
const haiku: ModelRow = { id: "haiku", name: "Haiku", description: "", efforts: [], legacy: false };
const old: ModelRow = { id: "old", name: "Old", description: "", efforts: ["low", "medium", "high"], legacy: true };
const codex: ModelRow = { id: "gpt", name: "GPT", description: "", efforts: ["minimal", "low", "medium"], legacy: false, defaultEffort: "medium" };

describe("the agent defaults preference", () => {
  it("reads a model and a reasoning level per provider and drops anything else", () => {
    expect(agentDefaultsOf({ claude: { model: "opus", effort: "xhigh" }, codex: { effort: "low" } })).toEqual({ claude: { model: "opus", effort: "xhigh" }, codex: { effort: "low" } });
    expect(agentDefaultsOf({ claude: { model: "", effort: "huge" }, codex: "gpt", other: { model: "x" } })).toEqual({});
    for (const value of [undefined, null, "opus", 1, []]) expect(agentDefaultsOf(value)).toEqual({});
  });

  it("starts a new chat on the chosen model while the provider lists it, else on the provider's first current model", () => {
    expect(defaultModelOf([opus, haiku], { model: "haiku" })).toBe("haiku");
    expect(defaultModelOf([old, opus], { model: "gone" })).toBe("opus");
    expect(defaultModelOf([old, opus], undefined)).toBe("opus");
    expect(defaultModelOf([], undefined)).toBeUndefined();
  });

  it("names a reasoning level: the chosen one when the model takes it, else the model's default, else High, else its first", () => {
    expect(defaultEffortOf(opus, "xhigh")).toBe("xhigh");
    expect(defaultEffortOf(opus, undefined)).toBe("high");
    expect(defaultEffortOf(codex, "max")).toBe("medium");
    expect(defaultEffortOf({ id: "gpt", name: "GPT", description: "", efforts: ["minimal", "low"], legacy: false }, undefined)).toBe("low");
    expect(defaultEffortOf(haiku, "high")).toBeUndefined();
    expect(defaultEffortOf(undefined, "high")).toBeUndefined();
  });

  it("fills a chat's missing reasoning level and keeps one it already names", () => {
    expect(withDefaultEffort({}, opus, "max")).toEqual({ effort: "max" });
    expect(withDefaultEffort({ effort: "low", thinking: true }, opus, "max")).toEqual({ effort: "low", thinking: true });
    expect(withDefaultEffort({ fastMode: true }, haiku, "max")).toEqual({ fastMode: true });
  });
});
