import { describe, expect, it } from "vitest";
import {
  type ClaudeSkill,
  claudeCommands,
  CODEX_FIXED_COMMANDS,
  codexSkills,
  discoverClaudeSkills,
  enabledPluginInstalls,
  hasSkillMention,
  mergeClaudeSkillSettings,
  offeredSkills,
  parseSkillFrontmatter,
  planClaudeSkillDispatch,
  syncedAccountSource,
  syncedBucket,
  syncedPluginFolder,
} from "../../src/index.ts";

const skill = (fields: string) => `---\n${fields}\n---\n\n# Body\n`;

describe("skill frontmatter", () => {
  it("reads the name and description", () => {
    expect(parseSkillFrontmatter(skill('name: tidy\ndescription: "Tidy the board"'))).toEqual({ name: "tidy", description: "Tidy the board" });
  });

  it("reads a folded description and user-invocable: no", () => {
    expect(parseSkillFrontmatter(skill("description: >\n  Lays out\n  the board\nuser-invocable: no"))).toEqual({
      description: "Lays out the board",
      userInvocable: false,
    });
  });

  it("answers nothing for a file with no frontmatter", () => {
    expect(parseSkillFrontmatter("# Just a heading\n")).toBeUndefined();
  });
});

describe("Claude's skills", () => {
  it("lists the config folder's and the project's skills, by name", () => {
    const skills = offeredSkills(
      discoverClaudeSkills({
        config: [{ folder: "tidy", text: skill("description: Tidy") }],
        project: [{ folder: "brief", text: skill("name: brief\ndescription: Read the brief") }],
        overrides: {},
      }),
    );
    expect(skills).toEqual([
      { name: "brief", description: "Read the brief" },
      { name: "tidy", description: "Tidy" },
    ]);
  });

  it("lets the config folder win a name clash", () => {
    const skills = offeredSkills(
      discoverClaudeSkills({
        config: [{ folder: "tidy", text: skill("description: From the config folder") }],
        project: [{ folder: "tidy", text: skill("description: From the project") }],
        overrides: {},
      }),
    );
    expect(skills).toEqual([{ name: "tidy", description: "From the config folder" }]);
  });

  it("leaves out skills switched off in Claude's settings or the person may not invoke, and keeps one with no frontmatter", () => {
    const { overrides } = mergeClaudeSkillSettings([
      { scope: "user", content: { skillOverrides: { tidy: "on", brief: "on" } } },
      { scope: "project", content: { skillOverrides: { tidy: "off" } } },
      { scope: "local", content: "not json" },
    ]);
    expect(overrides).toEqual({ tidy: "off", brief: "on" });
    const skills = offeredSkills(
      discoverClaudeSkills({
        config: [
          { folder: "tidy", text: skill("description: Tidy") },
          { folder: "hidden", text: skill("user-invocable: false") },
          { folder: "plain", text: "no frontmatter" },
        ],
        project: [{ folder: "brief", text: skill("description: Brief") }],
        overrides,
      }),
    );
    expect(skills.map((entry) => entry.name)).toEqual(["brief", "plain"]);
  });
});

describe("Claude's skill discovery", () => {
  const ORG = "e3929136-13bd-4148-a69e-de2138d31051";
  const ACCOUNT = "0ff4fafb-a3ac-4314-83a3-eeb7ea8b5728";
  const OTHER = "6a1c2a43-0b6f-4c55-9d2e-1f3d6f6e2b9a";

  it("names a local skill by its folder, a plugin's as <plugin>:<folder>, a synced one as anthropic-skills:<folder>", () => {
    const skills = discoverClaudeSkills({
      config: [{ folder: "tidy", text: skill("name: something-else\ndescription: Tidy"), path: "/c/tidy/SKILL.md" }],
      project: [],
      plugins: [
        { files: [{ folder: "docx", text: skill("description: Word files") }], prefix: "anthropic-skills", synced: true },
        { files: [{ folder: "figma use", text: skill("description: Figma") }], prefix: "figma" },
        { files: [{ folder: "root", text: skill("name: dessn:board\ndescription: Boards") }], prefix: "dessn", single: true },
      ],
      overrides: {},
    });
    expect(skills.map((entry) => entry.name)).toEqual(["anthropic-skills:docx", "dessn:board", "figma:figma-use", "tidy"]);
    expect(skills.find((entry) => entry.name === "tidy")?.path).toBe("/c/tidy/SKILL.md");
  });

  it("refuses a local skill that claims the synced namespace, and lets the first root win a name", () => {
    const skills = discoverClaudeSkills({
      config: [{ folder: "anthropic-skills", text: skill("description: Squatter") }, { folder: "brief", text: skill("description: First") }],
      project: [{ folder: "brief", text: skill("description: Second") }],
      overrides: {},
    });
    expect(skills.map((entry) => [entry.name, entry.description])).toEqual([["brief", "First"]]);
  });

  it("marks skills the person alone may start, from the frontmatter or an override; plugin skills ignore overrides", () => {
    const skills = discoverClaudeSkills({
      config: [{ folder: "deploy", text: skill("disable-model-invocation: true") }, { folder: "tidy", text: skill("description: Tidy") }],
      project: [],
      plugins: [{ files: [{ folder: "use", text: skill("description: Use") }], prefix: "figma" }],
      overrides: { tidy: "user-invocable-only", "figma:use": "off" },
    });
    expect(skills.map((entry) => [entry.name, entry.userInvocationOnly, entry.enabled])).toEqual([
      ["deploy", true, true],
      ["figma:use", false, true],
      ["tidy", true, true],
    ]);
  });

  it("merges the settings files: later entries win, a non-boolean plugin entry clears it, the project file cannot hide synced items", () => {
    expect(
      mergeClaudeSkillSettings([
        { scope: "user", content: { enabledPlugins: { "figma@official": true, "dessn@dessn": true }, skillOverrides: { tidy: "on" } } },
        { scope: "project", content: { enabledPlugins: { "figma@official": false }, syncClaudeAiSkills: false } },
        { scope: "local", content: { enabledPlugins: { "dessn@dessn": { version: "1" } }, skillOverrides: { tidy: "off" }, syncClaudeAiPlugins: false } },
      ]),
    ).toEqual({ overrides: { tidy: "off" }, enabledPlugins: { "figma@official": false }, syncedPluginsHidden: true, syncedSkillsHidden: false });
  });

  it("lets only the project's shared settings file fail to hide synced items, wherever it sits in the list", () => {
    const hidden = { syncClaudeAiSkills: false, syncClaudeAiPlugins: false };
    expect(mergeClaudeSkillSettings([{ scope: "project", content: hidden }, { scope: "user", content: {} }])).toMatchObject({ syncedPluginsHidden: false, syncedSkillsHidden: false });
    for (const scope of ["user", "local", "managed"] as const) {
      expect(mergeClaudeSkillSettings([{ scope: "project", content: {} }, { scope, content: hidden }])).toMatchObject({ syncedPluginsHidden: true, syncedSkillsHidden: true });
    }
  });

  it("drops a settings file's skill overrides when any of its values is not one Claude Code accepts", () => {
    const { overrides } = mergeClaudeSkillSettings([
      { scope: "user", content: { skillOverrides: { tidy: "off", brief: "name-only", plan: "user-invocable-only", draft: "on" } } },
      { scope: "project", content: { skillOverrides: { tidy: "on", brief: "hidden" } } },
      { scope: "local", content: { skillOverrides: { plan: "on", draft: 1 } } },
      { scope: "managed", content: { skillOverrides: ["off"] } },
    ]);
    expect(overrides).toEqual({ tidy: "off", brief: "name-only", plan: "user-invocable-only", draft: "on" });
  });

  it("loads each enabled plugin's first applicable install that exists", () => {
    const installed = {
      plugins: {
        "figma@official": [{ scope: "user", installPath: "/gone" }, { scope: "user", installPath: "/cache/figma" }],
        "dessn@dessn": [{ scope: "user", installPath: "/cache/dessn" }],
        "local@market": [{ scope: "project", installPath: "/cache/local", projectPath: "/other" }],
      },
    };
    const installs = enabledPluginInstalls(installed, { "figma@official": true, "dessn@dessn": false, "local@market": true }, "/project", (path) => path !== "/gone");
    expect(installs).toEqual([{ key: "figma@official", name: "figma", installPath: "/cache/figma" }]);
  });

  it("reads the account from the sign-in, unless an OAuth token in the environment overrides it", () => {
    expect(syncedAccountSource({ organizationUuid: ORG, accountUuid: ACCOUNT }, {})).toEqual({ kind: "signed-in", accountUuid: ACCOUNT });
    expect(syncedAccountSource({ organizationUuid: ORG }, {})).toEqual({ kind: "signed-in", accountUuid: undefined });
    expect(syncedAccountSource({ accountUuid: ACCOUNT }, { CLAUDE_CODE_OAUTH_TOKEN: "token", CLAUDE_CODE_ACCOUNT_UUID: OTHER })).toEqual({ kind: "environment", accountUuid: OTHER });
    expect(syncedAccountSource(undefined, { CLAUDE_CODE_ACCOUNT_UUID: OTHER })).toEqual({ kind: "environment", accountUuid: OTHER });
    expect(syncedAccountSource(undefined, { CLAUDE_CODE_ACCOUNT_UUID: "not-a-uuid" })).toEqual({ kind: "unknown" });
    expect(syncedAccountSource(null, {})).toEqual({ kind: "unknown" });
    expect(syncedAccountSource({ accountUuid: ACCOUNT }, { CLAUDE_CODE_OAUTH_TOKEN: "token" })).toEqual({ kind: "unknown" });
  });

  it("names the synced bucket after the organization and the account each source gives", () => {
    expect(syncedBucket({ organizationUuid: ORG.toUpperCase(), accountUuid: ACCOUNT }, {})).toBe(`${ORG}_${ACCOUNT}`);
    expect(syncedBucket({ organizationUuid: ORG }, {})).toBeUndefined();
    expect(syncedBucket({ organizationUuid: ORG, accountUuid: "unbound" }, {})).toBeUndefined();
    expect(syncedBucket(undefined, { CLAUDE_CODE_ORGANIZATION_UUID: ORG, CLAUDE_CODE_ACCOUNT_UUID: OTHER.toUpperCase() })).toBe(`${ORG}_${OTHER}`);
    expect(syncedBucket(undefined, { CLAUDE_CODE_ORGANIZATION_UUID: ORG })).toBe(`${ORG}_unbound`);
    expect(syncedBucket({ organizationUuid: "nope", accountUuid: ACCOUNT }, {})).toBeUndefined();
    expect(syncedBucket(undefined, {})).toBeUndefined();
  });

  it("finds a synced plugin's folder", () => {
    expect(syncedPluginFolder({ pluginId: "p", name: "Brand: kit. ", generation: 3 })).toBe("Brand_ kit~g3");
    expect(syncedPluginFolder({ pluginId: "p", name: ".hidden" })).toBeUndefined();
  });
});

describe("sending a skill to Claude", () => {
  const found = (name: string, userInvocationOnly = false): ClaudeSkill => ({
    name,
    description: "",
    path: `/s/${name}/SKILL.md`,
    enabled: true,
    userInvocable: true,
    userInvocationOnly,
  });
  const skills = [found("tidy"), found("figma:use"), found("deploy", true)];

  it("turns a skill that opens the prompt into its command block", () => {
    expect(planClaudeSkillDispatch("$tidy the board", skills)).toEqual({ leadingText: "", commandText: "/tidy the board" });
  });

  it("leaves out a skill that is switched off or that the person may not invoke", () => {
    expect(planClaudeSkillDispatch("$tidy and $deploy", [{ ...found("tidy"), enabled: false }, { ...found("deploy"), userInvocable: false }])).toBeUndefined();
  });

  it("puts the text before the last skill ahead of it, every mention as /name, and points Claude at an earlier user-only skill's file", () => {
    expect(planClaudeSkillDispatch("first $deploy, then use $figma:use on it.", skills)).toEqual({
      leadingText: "first /deploy [The user invoked this skill. Follow the instructions at: /s/deploy/SKILL.md], then use /figma:use on it.",
      commandText: "/figma:use on it.",
    });
    expect(planClaudeSkillDispatch("please $tidy.", skills)).toEqual({ leadingText: "please /tidy.", commandText: "/tidy ." });
  });

  it("leaves money and unknown names alone", () => {
    expect(hasSkillMention("it costs $20k")).toBe(false);
    expect(planClaudeSkillDispatch("costs $20 and $unknown", skills)).toBeUndefined();
  });
});

describe("slash commands", () => {
  it("gives Claude /compact and then the commands its initialization lists, once each", () => {
    expect(claudeCommands([{ name: "review", description: "Review a PR" }, { name: "/compact" }]).map((command) => command.name)).toEqual(["compact", "review"]);
  });

  it("gives Codex compact and feedback, and its enabled skills", () => {
    expect(CODEX_FIXED_COMMANDS.map((command) => command.name)).toEqual(["compact", "feedback"]);
    expect(
      codexSkills({
        data: [{ cwd: "/p", errors: [], skills: [{ name: "a", description: "A", enabled: true }, { name: "b", description: "B", enabled: false }] }],
      }),
    ).toEqual([{ name: "a", description: "A" }]);
  });
});
