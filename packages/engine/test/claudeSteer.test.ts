import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { startAgentEngine } from "./agent.ts";
import { fakeClaudeTurns, fakeShell } from "./agentFakes.ts";
import { makeTempDir } from "./harness.ts";

const claudeEngine = async (echo: boolean) => {
  const dir = await makeTempDir("unframed-claude-");
  const claude = await fakeClaudeTurns(join(dir, "bin"));
  const shell = await fakeShell(join(dir, "shell"));
  return startAgentEngine({
    dotenv: `CLAUDE_PATH=${claude}\nCODEX_PATH=${join(dir, "none")}\n`,
    env: { UNFRAMED_TEST_AGENT_SCRIPT: undefined, SHELL: shell, FAKE_SHELL_PATH: "", ...(echo ? { FAKE_CLAUDE_ECHO: "1" } : {}) },
  });
};

describe("a steer Claude reads only after its turn ends", () => {
  it("keeps the turn open until Claude has answered the steer", async () => {
    const agent = await claudeEngine(true);
    const chatId = await agent.createChat({ modelSelection: { provider: "claude", model: "claude-opus-5-5", traits: {} } });
    await agent.send(chatId, "make the titles red, take your time");
    await agent.send(chatId, "and blue, take your time", { steer: true });
    const chat = await agent.settled(chatId, 1);

    expect(chat.latestTurn?.state).toBe("completed");
    const replies = chat.messages.filter((message) => message.role === "assistant");
    expect(replies.map((message) => message.text)).toEqual([expect.stringMatching(/take your time$/), expect.stringMatching(/and blue, take your time$/)]);
    expect(replies.every((message) => message.turnId === chat.latestTurn?.turnId)).toBe(true);
  }, 30_000);

  it("ends the turn on its result when Claude does not echo prompts, so it never waits on a steer it cannot see read", async () => {
    const agent = await claudeEngine(false);
    const chatId = await agent.createChat({ modelSelection: { provider: "claude", model: "claude-opus-5-5", traits: {} } });
    await agent.send(chatId, "make the titles red, take your time");
    await agent.send(chatId, "and blue, take your time", { steer: true });
    const chat = await agent.settled(chatId, 1);
    expect(chat.latestTurn?.state).toBe("completed");
    expect(chat.messages.filter((message) => message.role === "assistant").map((message) => message.text)).toEqual([expect.stringMatching(/red, take your time$/)]);
  }, 30_000);
});
