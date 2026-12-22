import { existsSync, realpathSync } from "node:fs";
import { readdir, readFile } from "node:fs/promises";
import { homedir } from "node:os";
import { basename, isAbsolute, join, relative, resolve, sep } from "node:path";
import {
  discoverClaudeSkills,
  enabledPluginInstalls,
  mergeClaudeSkillSettings,
  SYNCED_SKILL_PREFIX,
  syncedBucket,
  syncedPluginFolder,
  type ClaudeSettingsFile,
  type ClaudeSettingsScope,
  type ClaudeSkill,
  type SkillFile,
  type SkillRoot,
} from "@unframed/domain";

const readJson = async (path: string): Promise<unknown> => {
  try {
    return JSON.parse(await readFile(path, "utf8"));
  } catch {
    return undefined;
  }
};

const managedDirectory = (platform: NodeJS.Platform, env: Record<string, string>): string | undefined => {
  if (platform === "darwin") return "/Library/Application Support/ClaudeCode";
  if (platform === "win32") return env.ProgramFiles ? join(env.ProgramFiles, "ClaudeCode") : undefined;
  return "/etc/claude-code";
};

const readSkillFolder = async (root: string): Promise<SkillFile[]> => {
  const names = await readdir(root).catch(() => [] as string[]);
  const files: SkillFile[] = [];
  for (const folder of names.sort()) {
    if (folder.startsWith(".")) continue;
    const path = join(root, folder, "SKILL.md");
    const text = await readFile(path, "utf8").catch(() => undefined);
    if (text !== undefined) files.push({ folder, text, path });
  }
  return files;
};

const readPrefixedRoot = async (directory: string, prefix: string): Promise<SkillRoot> => {
  const path = join(directory, "SKILL.md");
  const text = await readFile(path, "utf8").catch(() => undefined);
  if (text !== undefined) return { files: [{ folder: basename(directory), text, path }], prefix, single: true };
  return { files: await readSkillFolder(directory), prefix };
};

const inside = (directory: string, candidate: string): boolean => {
  const rel = relative(directory, candidate);
  return rel !== ".." && !rel.startsWith(`..${sep}`) && !isAbsolute(rel);
};

const realPath = (path: string): string | undefined => {
  try {
    return realpathSync(path);
  } catch {
    return undefined;
  }
};

const pluginRoots = async (installPath: string, prefix: string, declared: unknown): Promise<SkillRoot[]> => {
  const roots: SkillRoot[] = [];
  const defaultDirectory = join(installPath, "skills");
  const hasDefault = existsSync(defaultDirectory);
  if (hasDefault) roots.push(await readPrefixedRoot(defaultDirectory, prefix));
  if (declared === undefined && !hasDefault && existsSync(join(installPath, "SKILL.md"))) roots.push(await readPrefixedRoot(installPath, prefix));
  const list = typeof declared === "string" ? [declared] : Array.isArray(declared) ? declared.filter((entry): entry is string => typeof entry === "string") : [];
  const canonicalInstall = realPath(installPath);
  for (const entry of list) {
    const directory = resolve(installPath, entry);
    const canonical = realPath(directory);
    if (!inside(installPath, directory) || canonicalInstall === undefined || canonical === undefined || !inside(canonicalInstall, canonical)) continue;
    roots.push(await readPrefixedRoot(directory, prefix));
  }
  return roots;
};

const manifestOf = async (pluginPath: string): Promise<{ name?: string; skills?: unknown }> => {
  const manifest = await readJson(join(pluginPath, ".claude-plugin", "plugin.json"));
  if (typeof manifest !== "object" || manifest === null) return {};
  const record = manifest as { name?: unknown; skills?: unknown };
  return {
    ...(typeof record.name === "string" && record.name !== "" ? { name: record.name } : {}),
    ...(record.skills === undefined ? {} : { skills: record.skills }),
  };
};

export const scanClaudeSkills = async (env: Record<string, string>, projectFolder: string | undefined, platform: NodeJS.Platform = process.platform): Promise<ClaudeSkill[]> => {
  const home = env.HOME ?? homedir();
  const customConfig = env.CLAUDE_CONFIG_DIR?.trim();
  const configDir = customConfig ? resolve(customConfig) : join(home, ".claude");
  const managed = managedDirectory(platform, env);
  const settingsFile = async (scope: ClaudeSettingsScope, path: string): Promise<ClaudeSettingsFile> => ({ scope, content: await readJson(path) });
  const settings = mergeClaudeSkillSettings(
    await Promise.all([
      settingsFile("user", join(configDir, "settings.json")),
      ...(projectFolder === undefined ? [] : [settingsFile("project", join(projectFolder, ".claude", "settings.json")), settingsFile("local", join(projectFolder, ".claude", "settings.local.json"))]),
      ...(managed ? [settingsFile("managed", join(managed, "managed-settings.json"))] : []),
    ]),
  );

  const account = (await readJson(customConfig ? join(configDir, ".claude.json") : join(home, ".claude.json"))) as { oauthAccount?: unknown } | undefined;
  const bucket = syncedBucket(account?.oauthAccount, env);

  const plugins: SkillRoot[] = [];
  if (bucket !== undefined && !settings.syncedSkillsHidden && existsSync(join(configDir, "skills", "synced", `.bucket-${bucket}`))) {
    plugins.push({ files: await readSkillFolder(join(configDir, "skills", "synced", bucket)), prefix: SYNCED_SKILL_PREFIX, synced: true });
  }

  const base = projectFolder ?? ".";
  const pluginsPath = env.CLAUDE_CODE_PLUGIN_CACHE_DIR ? resolve(base, env.CLAUDE_CODE_PLUGIN_CACHE_DIR.replace(/^~(?=$|\/)/, home)) : join(configDir, "plugins");
  const installs = enabledPluginInstalls(await readJson(join(pluginsPath, "installed_plugins.json")), settings.enabledPlugins, projectFolder, (path) => existsSync(resolve(base, path)));
  const claimed = new Set<string>();
  for (const install of installs) {
    const installPath = resolve(base, install.installPath);
    const manifest = await manifestOf(installPath);
    const prefix = manifest.name ?? install.name;
    claimed.add(prefix.toLowerCase());
    plugins.push(...(await pluginRoots(installPath, prefix, manifest.skills)));
  }

  const syncedPlugins = join(configDir, "plugins", "synced");
  if (bucket !== undefined && !settings.syncedPluginsHidden && existsSync(join(syncedPlugins, `.bucket-${bucket}`))) {
    const disabled = new Set(Object.entries(settings.enabledPlugins).flatMap(([key, on]) => (!on && key.endsWith("@synced") ? [key.slice(0, -"@synced".length).toLowerCase()] : [])));
    const manifest = (await readJson(join(syncedPlugins, bucket, "manifest.json"))) as { plugins?: unknown } | undefined;
    for (const row of Array.isArray(manifest?.plugins) ? manifest.plugins : []) {
      const folder = syncedPluginFolder(row);
      if (folder === undefined) continue;
      const pluginPath = join(syncedPlugins, bucket, folder);
      const own = await manifestOf(pluginPath);
      const prefix = own.name ?? folder.replace(/~g\d+$/, "");
      const key = prefix.toLowerCase();
      if (claimed.has(key) || disabled.has(key)) continue;
      claimed.add(key);
      plugins.push(...(await pluginRoots(pluginPath, prefix, own.skills)));
    }
  }

  return discoverClaudeSkills({
    config: [...(managed ? await readSkillFolder(join(managed, ".claude", "skills")) : []), ...(await readSkillFolder(join(configDir, "skills")))],
    project: projectFolder === undefined ? [] : await readSkillFolder(join(projectFolder, ".claude", "skills")),
    plugins,
    overrides: settings.overrides,
  });
};
