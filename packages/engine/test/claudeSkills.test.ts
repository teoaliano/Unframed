import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { CHAT_TITLE_PROMPT } from "@unframed/domain";
import { describe, expect, it } from "vitest";
import { startAgentEngine } from "./agent.ts";
import { fakeClaudeTurns, fakeShell } from "./agentFakes.ts";
import { makeTempDir } from "./harness.ts";

const TITLE_REQUEST = CHAT_TITLE_PROMPT.slice(0, CHAT_TITLE_PROMPT.indexOf("<first message>"));

type Block = { type: string; text?: string };

const sentContent = async (log: string): Promise<Block[][]> =>
  (await readFile(log, "utf8").catch(() => ""))
    .split("\n")
    .filter((line) => line !== "")
    .map((line) => (JSON.parse(line) as { content: Block[] | string }).content)
    .filter((content): content is Block[] => Array.isArray(content) && !(content[0]?.text ?? "").startsWith(TITLE_REQUEST));

const skillFolder = async (root: string, path: string, description: string, extra = "") => {
  await mkdir(join(root, path), { recursive: true });
  await writeFile(join(root, path, "SKILL.md"), `---\ndescription: ${description}\n${extra}---\n\nBody\n`);
};

describe("Claude runs a skill named in a message", () => {
  it("sends the last $skill as a /skill block after the rest of the message, and a plugin's skill by its prefixed name", async () => {
    const dir = await makeTempDir("unframed-claude-");
    const config = join(dir, "claude-config");
    await skillFolder(config, "skills/tidy", "Tidy the board");
    await skillFolder(config, "skills/hidden", "Only the model runs this", "user-invocable: false\n");
    const plugin = join(config, "plugins/cache/market/brand/1.0.0");
    await skillFolder(plugin, "skills/apply", "Apply the brand");
    await writeFile(join(config, "plugins/installed_plugins.json"), JSON.stringify({ plugins: { "brand@market": [{ scope: "user", installPath: plugin }] } }));
    await writeFile(join(config, "settings.json"), JSON.stringify({ enabledPlugins: { "brand@market": true } }));
    const claude = await fakeClaudeTurns(join(dir, "bin"));
    const shell = await fakeShell(join(dir, "shell"));
    const messages = join(dir, "messages.log");
    const agent = await startAgentEngine({
      dotenv: `CLAUDE_PATH=${claude}\nCODEX_PATH=${join(dir, "none")}\n`,
      env: { UNFRAMED_TEST_AGENT_SCRIPT: undefined, SHELL: shell, FAKE_SHELL_PATH: "", FAKE_CLAUDE_MESSAGES: messages, CLAUDE_CONFIG_DIR: config },
    });
    const chatId = await agent.createChat({ modelSelection: { provider: "claude", model: "claude-opus-5-5", traits: {} } });
    await agent.send(chatId, "$tidy the board");
    await agent.settled(chatId, 1);
    await agent.send(chatId, "use $tidy then $brand:apply on it, costs $20");
    await agent.settled(chatId, 2);
    await agent.send(chatId, "what about $unknown?");
    await agent.settled(chatId, 3);
    await agent.send(chatId, "try $hidden here");
    await agent.settled(chatId, 4);

    const [first, second, third, fourth] = await sentContent(messages);
    expect(first!.filter((block) => block.type === "text").at(-1)!.text).toBe("/tidy the board");
    const secondTexts = second!.filter((block) => block.type === "text").map((block) => block.text);
    expect(secondTexts.at(-1)).toBe("/brand:apply on it, costs $20");
    expect(secondTexts.at(-2)).toMatch(/use \/tidy then \/brand:apply on it, costs \$20$/);
    expect(third!.filter((block) => block.type === "text").at(-1)!.text).toMatch(/what about \$unknown\?$/);
    expect(fourth!.filter((block) => block.type === "text").at(-1)!.text).toMatch(/try \$hidden here$/);
  }, 60_000);
});
