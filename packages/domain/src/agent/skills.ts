/**
 * The slash commands and skills each provider offers the composer (spec 07, used by spec
 * 08). Claude's skills are scanned from `SKILL.md` folders; Codex's come from its
 * app-server. These rules parse and merge what was found.
 */

export interface OfferedCommand {
  readonly name: string;
  readonly description: string;
}

export const CLAUDE_FIXED_COMMANDS: ReadonlyArray<OfferedCommand> = [
  { name: "compact", description: "Summarise the conversation so far to free up context." },
];

export const CODEX_FIXED_COMMANDS: ReadonlyArray<OfferedCommand> = [
  { name: "compact", description: "Summarise the conversation so far to free up context." },
  { name: "feedback", description: "Send feedback about this conversation to the Codex team." },
];

export const claudeCommands = (listed: ReadonlyArray<{ readonly name: string; readonly description?: string }>): OfferedCommand[] => {
  const commands = [...CLAUDE_FIXED_COMMANDS];
  for (const command of listed) {
    const name = command.name.replace(/^\//, "").trim();
    if (name === "" || commands.some((known) => known.name === name)) continue;
    commands.push({ name, description: command.description?.trim() ?? "" });
  }
  return commands;
};

export interface SkillFrontmatter {
  readonly name?: string;
  readonly description?: string;
  readonly userInvocable?: boolean;
  readonly userInvocationOnly?: boolean;
}

const FRONTMATTER = /^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/;

const yamlBoolean = (value: string): boolean | undefined => {
  switch (value.trim().toLowerCase()) {
    case "true":
    case "yes":
    case "on":
    case "y":
    case "1":
      return true;
    case "false":
    case "no":
    case "off":
    case "n":
    case "0":
      return false;
    default:
      return undefined;
  }
};

const unquote = (value: string): string => {
  const trimmed = value.trim();
  if (trimmed.length >= 2 && ((trimmed.startsWith('"') && trimmed.endsWith('"')) || (trimmed.startsWith("'") && trimmed.endsWith("'")))) {
    return trimmed.slice(1, -1);
  }
  return trimmed;
};

export const parseSkillFrontmatter = (text: string): SkillFrontmatter | undefined => {
  const match = FRONTMATTER.exec(text);
  if (!match) return undefined;
  const fields = new Map<string, string>();
  let key: string | undefined;
  for (const line of match[1]!.split(/\r?\n/)) {
    const entry = /^([A-Za-z][\w-]*)\s*:\s*(.*)$/.exec(line);
    if (entry) {
      key = entry[1]!;
      fields.set(key, entry[2]!);
    } else if (key !== undefined && /^\s+\S/.test(line)) {
      fields.set(key, `${fields.get(key) ?? ""} ${line.trim()}`.trim());
    }
  }
  const name = fields.has("name") ? unquote(fields.get("name")!) : undefined;
  const description = fields.has("description") ? unquote(fields.get("description")!).replace(/^[>|][-+]?\s*/, "") : undefined;
  const invocable = fields.has("user-invocable") ? yamlBoolean(fields.get("user-invocable")!) : undefined;
  const modelInvocationOff = fields.has("disable-model-invocation") ? yamlBoolean(fields.get("disable-model-invocation")!) : undefined;
  return {
    ...(name ? { name } : {}),
    ...(description ? { description } : {}),
    ...(invocable === false ? { userInvocable: false } : {}),
    ...(modelInvocationOff === true ? { userInvocationOnly: true } : {}),
  };
};

const SCRIPT_PUNCTUATION = String.raw`(?=[　-〿＀-￯،؛؟۔])[\p{P}\p{S}]`;

const SKILL_TRAILING_PUNCTUATION = String.raw`*~.,;:!?…)\]}"'’”»`;
const SKILL_TRAILING_END = String.raw`\s|$|${SCRIPT_PUNCTUATION}`;
const SKILL_TRAILING_BOUNDARY = String.raw`(?=${SKILL_TRAILING_END}|[${SKILL_TRAILING_PUNCTUATION}]+(?=${SKILL_TRAILING_END}))`;
const AMOUNT = String.raw`[0-9][0-9_]*(?:[kK]|[mMbBtT]n?|[eE][0-9]+)?`;
const SKILL_MENTION_SOURCE = String.raw`((?:^|\s|${SCRIPT_PUNCTUATION})[*~]*)\p{Sc}(?!${AMOUNT}(?:-${AMOUNT})?(?![a-zA-Z0-9_-]|:[a-zA-Z0-9_-]))(?=[a-zA-Z0-9:_-]*[a-zA-Z])([a-zA-Z0-9][a-zA-Z0-9_-]*(?::[a-zA-Z0-9_-]+)*)`;

const SKILL_MENTION_PATTERN = new RegExp(`${SKILL_MENTION_SOURCE}${SKILL_TRAILING_BOUNDARY}`, "gu");

export const hasSkillMention = (text: string): boolean => !text.matchAll(SKILL_MENTION_PATTERN).next().done;

export const mentionsSkill = (text: string, names: ReadonlyArray<string>): boolean =>
  names.length > 0 && [...text.matchAll(SKILL_MENTION_PATTERN)].some((match) => names.includes(match[2] ?? ""));

const mentionable = (name: string): boolean => {
  const [mention] = `$${name}`.matchAll(SKILL_MENTION_PATTERN);
  return mention?.[2] === name;
};

export interface SkillFile {
  readonly folder: string;
  readonly text: string;
  readonly path?: string;
}

export interface SkillRoot {
  readonly files: ReadonlyArray<SkillFile>;
  readonly prefix?: string;
  readonly synced?: boolean;
  readonly single?: boolean;
}

export interface ClaudeSkill extends OfferedCommand {
  readonly path: string;
  readonly enabled: boolean;
  readonly userInvocable: boolean;
  readonly userInvocationOnly: boolean;
}

export interface ClaudeSkillSources {
  readonly config: ReadonlyArray<SkillFile>;
  readonly project: ReadonlyArray<SkillFile>;
  readonly plugins?: ReadonlyArray<SkillRoot>;
  readonly overrides: Readonly<Record<string, string>>;
}

export const SYNCED_SKILL_PREFIX = "anthropic-skills";

const reservedName = (name: string | undefined): boolean => {
  const lower = name?.toLowerCase();
  return lower === SYNCED_SKILL_PREFIX || lower?.startsWith(`${SYNCED_SKILL_PREFIX}:`) === true;
};

export const discoverClaudeSkills = (sources: ClaudeSkillSources): ClaudeSkill[] => {
  const roots: SkillRoot[] = [{ files: sources.config }, { files: sources.project }, ...(sources.plugins ?? [])];
  const byName = new Map<string, ClaudeSkill>();
  for (const root of roots) {
    for (const file of root.files) {
      const frontmatter = parseSkillFrontmatter(file.text) ?? {};
      const folder = file.folder.trim();
      if (folder === "") continue;
      let name = folder;
      if (root.prefix === undefined) {
        if (reservedName(folder) || reservedName(frontmatter.name)) continue;
      } else {
        const declared = root.single ? (frontmatter.name ?? "") : "";
        const unprefixed = declared.startsWith(`${root.prefix}:`) ? declared.slice(root.prefix.length + 1) : declared;
        name = `${root.prefix}:${root.synced ? folder : (unprefixed || folder).replace(/[^a-zA-Z0-9_-]/g, "-")}`;
        if (!mentionable(name)) continue;
      }
      if (byName.has(name)) continue;
      const override = root.prefix === undefined ? sources.overrides[name] : root.synced ? (sources.overrides[name] ?? sources.overrides[folder]) : undefined;
      byName.set(name, {
        name,
        description: frontmatter.description ?? "",
        path: file.path ?? "",
        enabled: override !== "off",
        userInvocable: frontmatter.userInvocable !== false,
        userInvocationOnly: frontmatter.userInvocationOnly === true || override === "user-invocable-only",
      });
    }
  }
  return [...byName.values()].sort((a, b) => a.name.localeCompare(b.name));
};

export const offeredSkills = (skills: ReadonlyArray<ClaudeSkill>): OfferedCommand[] => {
  const seen = new Set<string>();
  const offered: OfferedCommand[] = [];
  for (const skill of skills) {
    const key = skill.name.trim().toLowerCase().normalize("NFC");
    if (!skill.enabled || !skill.userInvocable || seen.has(key)) continue;
    seen.add(key);
    offered.push({ name: skill.name, description: skill.description });
  }
  return offered;
};

export interface ClaudeSkillSettings {
  readonly overrides: Record<string, string>;
  readonly enabledPlugins: Record<string, boolean>;
  readonly syncedPluginsHidden: boolean;
  readonly syncedSkillsHidden: boolean;
}

export type ClaudeSettingsScope = "user" | "project" | "local" | "managed";

export interface ClaudeSettingsFile {
  readonly scope: ClaudeSettingsScope;
  readonly content: unknown;
}

const SKILL_OVERRIDE_VALUES: ReadonlySet<unknown> = new Set(["on", "name-only", "user-invocable-only", "off"]);

const validSkillOverrides = (value: unknown): Readonly<Record<string, string>> | undefined => {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return undefined;
  const entries = Object.entries(value);
  return entries.every(([, setting]) => SKILL_OVERRIDE_VALUES.has(setting)) ? (Object.fromEntries(entries) as Record<string, string>) : undefined;
};

export const mergeClaudeSkillSettings = (files: ReadonlyArray<ClaudeSettingsFile>): ClaudeSkillSettings => {
  const overrides: Record<string, string> = {};
  const enabledPlugins: Record<string, boolean> = {};
  let syncedPluginsHidden = false;
  let syncedSkillsHidden = false;
  for (const { scope, content } of files) {
    if (typeof content !== "object" || content === null) continue;
    const record = content as { skillOverrides?: unknown; enabledPlugins?: unknown; syncClaudeAiPlugins?: unknown; syncClaudeAiSkills?: unknown };
    Object.assign(overrides, validSkillOverrides(record.skillOverrides));
    if (typeof record.enabledPlugins === "object" && record.enabledPlugins !== null) {
      for (const [key, value] of Object.entries(record.enabledPlugins)) {
        if (typeof value === "boolean") enabledPlugins[key] = value;
        else delete enabledPlugins[key];
      }
    }
    if (scope === "project") continue;
    if (record.syncClaudeAiPlugins === false) syncedPluginsHidden = true;
    if (record.syncClaudeAiSkills === false) syncedSkillsHidden = true;
  }
  return { overrides, enabledPlugins, syncedPluginsHidden, syncedSkillsHidden };
};

export interface PluginInstall {
  readonly key: string;
  readonly name: string;
  readonly installPath: string;
}

export const enabledPluginInstalls = (
  installed: unknown,
  enabledPlugins: Readonly<Record<string, boolean>>,
  projectFolder: string | undefined,
  exists: (path: string) => boolean,
): PluginInstall[] => {
  const plugins = (installed as { plugins?: unknown } | undefined)?.plugins;
  if (typeof plugins !== "object" || plugins === null) return [];
  const installs: PluginInstall[] = [];
  for (const [key, entries] of Object.entries(plugins).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))) {
    if (enabledPlugins[key] !== true || !Array.isArray(entries)) continue;
    const applicable = entries.filter((entry): entry is { scope: string; installPath: string; projectPath?: string } => {
      const record = entry as { scope?: unknown; installPath?: unknown; projectPath?: unknown };
      if (typeof record.installPath !== "string" || record.installPath === "") return false;
      if (record.scope === "user" || record.scope === "managed") return true;
      return (record.scope === "project" || record.scope === "local") && projectFolder !== undefined && record.projectPath === projectFolder;
    });
    const install = applicable.find((entry) => exists(entry.installPath));
    if (!install) continue;
    const name = key.split("@")[0] ?? "";
    if (name !== "") installs.push({ key, name, installPath: install.installPath });
  }
  return installs;
};

const syncedPluginDirectoryName =(name: string): string => name.replace(/[<>:"|?*\\/]/g, "_").replace(/[. ]+$/, "");

const ACCOUNT_UUID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

export type SyncedAccountSource =
  | { readonly kind: "signed-in"; readonly accountUuid: string | undefined }
  | { readonly kind: "environment"; readonly accountUuid: string }
  | { readonly kind: "unknown" };

export const syncedAccountSource = (account: unknown, env: Readonly<Record<string, string | undefined>>): SyncedAccountSource => {
  if (account !== undefined && account !== null && !env.CLAUDE_CODE_OAUTH_TOKEN) {
    const accountUuid = (account as { accountUuid?: unknown }).accountUuid;
    return { kind: "signed-in", accountUuid: typeof accountUuid === "string" ? accountUuid : undefined };
  }
  const envAccount = env.CLAUDE_CODE_ACCOUNT_UUID;
  return envAccount !== undefined && ACCOUNT_UUID.test(envAccount) ? { kind: "environment", accountUuid: envAccount } : { kind: "unknown" };
};

const bucketAccount = (source: SyncedAccountSource): string | undefined => {
  if (source.kind === "unknown") return "unbound";
  return source.accountUuid !== undefined && ACCOUNT_UUID.test(source.accountUuid) ? source.accountUuid.toLowerCase() : undefined;
};

export const syncedBucket = (account: unknown, env: Readonly<Record<string, string | undefined>>): string | undefined => {
  const oauthOrganization = (account as { organizationUuid?: unknown } | undefined)?.organizationUuid;
  const organization = env.CLAUDE_CODE_ORGANIZATION_UUID ?? (typeof oauthOrganization === "string" ? oauthOrganization : undefined);
  const accountId = bucketAccount(syncedAccountSource(account, env));
  if (organization === undefined || !ACCOUNT_UUID.test(organization) || accountId === undefined) return undefined;
  return `${organization.toLowerCase()}_${accountId}`;
};

export const syncedPluginFolder = (row: unknown): string | undefined => {
  const record = row as { pluginId?: unknown; name?: unknown; generation?: unknown } | undefined;
  if (typeof record?.pluginId !== "string" || typeof record.name !== "string") return undefined;
  const folder = syncedPluginDirectoryName(record.name);
  if (folder === "" || folder.startsWith(".")) return undefined;
  const generation = record.generation;
  return typeof generation === "number" && Number.isInteger(generation) && generation >= 2 ? `${folder}~g${generation}` : folder;
};

export interface ClaudeSkillDispatch {
  readonly leadingText: string;
  readonly commandText: string;
}

export const planClaudeSkillDispatch = (prompt: string, discovered: ReadonlyArray<ClaudeSkill>): ClaudeSkillDispatch | undefined => {
  const skills = new Map(discovered.filter((skill) => skill.enabled && skill.userInvocable).map((skill) => [skill.name, skill] as const));
  const mentions = [...prompt.matchAll(SKILL_MENTION_PATTERN)].flatMap((match) => {
    const name = match[2] ?? "";
    const skill = skills.get(name);
    if (!skill) return [];
    const start = (match.index ?? 0) + (match[1]?.length ?? 0);
    return [{ name, skill, start, end: (match.index ?? 0) + match[0].length }];
  });
  const last = mentions.at(-1);
  if (!last) return undefined;
  const annotated = new Set([last.name]);
  let withSlashes = "";
  let cursor = 0;
  for (const mention of mentions) {
    withSlashes += `${prompt.slice(cursor, mention.start)}/${mention.name}`;
    if (mention.skill.userInvocationOnly && !annotated.has(mention.name)) {
      withSlashes += ` [The user invoked this skill. Follow the instructions at: ${mention.skill.path}]`;
      annotated.add(mention.name);
    }
    cursor = mention.end;
  }
  withSlashes = `${withSlashes}${prompt.slice(cursor)}`.trimEnd();
  const trailing = prompt.slice(last.end);
  const separator = trailing.length > 0 && !/^\s/.test(trailing) ? " " : "";
  return {
    leadingText: prompt.slice(0, last.start).trim().length > 0 ? withSlashes : "",
    commandText: `/${last.name}${separator}${trailing}`.trimEnd(),
  };
};

export const codexSkills = (answer: unknown): OfferedCommand[] => {
  const skills: OfferedCommand[] = [];
  const entries = (answer as { data?: unknown } | undefined)?.data;
  if (!Array.isArray(entries)) return skills;
  for (const entry of entries) {
    const list = (entry as { skills?: unknown }).skills;
    if (!Array.isArray(list)) continue;
    for (const skill of list) {
      const record = skill as { name?: unknown; description?: unknown; shortDescription?: unknown; enabled?: unknown };
      if (typeof record.name !== "string" || record.enabled === false) continue;
      if (skills.some((known) => known.name === record.name)) continue;
      const description = typeof record.shortDescription === "string" ? record.shortDescription : typeof record.description === "string" ? record.description : "";
      skills.push({ name: record.name, description });
    }
  }
  return skills;
};
