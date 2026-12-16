import { existsSync } from "node:fs";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { CODE_CHANGED, CODE_ROLLED_BACK, type Chat } from "@unframed/domain";
import { describe, expect, it } from "vitest";
import { git } from "./gitRepos.ts";
import { startRepositoryAgent, type RepositoryAgent } from "./repositoryAgent.ts";

const BIG = 6 * 1024 * 1024;

const codeChanged = (chat: Chat, turnCount: number): { files?: unknown } | undefined => {
  const turnId = chat.turns.find((turn) => turn.turnCount === turnCount)?.turnId;
  return chat.activities.find((activity) => activity.kind === CODE_CHANGED && activity.turnId === turnId)?.payload as { files?: unknown } | undefined;
};

const checkpoints = (root: string) =>
  git(root, "for-each-ref", "--format=%(refname)", "refs/unframed/")
    .split("\n")
    .filter((line) => line !== "");

const gitState = (agent: RepositoryAgent) => ({
  head: git(agent.instance.worktree, "rev-parse", "HEAD"),
  branch: git(agent.instance.worktree, "symbolic-ref", "HEAD"),
  index: git(agent.instance.worktree, "ls-files", "-s"),
  staged: git(agent.instance.worktree, "diff", "--cached", "--name-only"),
  heads: git(agent.root, "for-each-ref", "refs/heads/"),
  rootStatus: git(agent.root, "status", "--porcelain"),
});

const read = (agent: RepositoryAgent, path: string) => readFile(join(agent.instance.worktree, path), "utf8");

const setupSettled = async (agent: RepositoryAgent) => {
  const { repository } = await agent.rpc.call("repositories.read", { project: agent.project });
  await agent.settled(repository!.setupChat!, 1);
};

describe("an Instance's checkpoints", () => {
  it("checkpoints the worktree as each turn starts, lists what the turn changed, and rolls back to any of them without moving the branch or the index", { timeout: 120_000 }, async () => {
    const agent = await startRepositoryAgent({}, {}, { ".gitignore": ".env*\n!.env.example\nnode_modules/\npackage-lock.json\ninstalled.txt\ncache/\n" });
    const { worktree } = agent.instance;
    await setupSettled(agent);
    await mkdir(join(worktree, "media"), { recursive: true });
    await writeFile(join(worktree, "media", "big.mov"), Buffer.alloc(BIG, 1));
    await writeFile(join(worktree, "notes.txt"), "mine\n");
    await agent.script("edit", {
      when: "^edit",
      turns: [
        {
          text: "Edited.",
          files: {
            "src/pages/index.html": "<h1>Hello, world</h1>\n",
            "src/pages/pricing.html": "<h1>Pricing</h1>\n",
            "cache/build.txt": "ignored\n",
            ".unframed/mock-user.js": "export const user = {};\n",
            "notes.txt": null,
          },
        },
        { text: "Looked." },
        { text: "Edited again.", files: { "src/pages/index.html": "<h1>Hi</h1>\n", "src/app/deep/new.ts": "export const x = 1;\n" } },
      ],
    });
    const before = gitState(agent);
    const chatId = await agent.createChat();

    await agent.send(chatId, "edit the app", { selection: [agent.screen.id] });
    let chat = await agent.settled(chatId, 1);
    expect(codeChanged(chat, 1)).toEqual({
      instance: agent.instance.id,
      turnCount: 1,
      files: [
        { path: "notes.txt", change: "deleted" },
        { path: "src/pages/index.html", change: "modified" },
        { path: "src/pages/pricing.html", change: "added" },
      ],
      count: 3,
    });

    await agent.send(chatId, "look");
    chat = await agent.settled(chatId, 2);
    expect(codeChanged(chat, 2)).toBeUndefined();

    await writeFile(join(worktree, "media", "big.mov"), Buffer.alloc(BIG, 2));
    await agent.send(chatId, "edit again");
    chat = await agent.settled(chatId, 3);
    expect(codeChanged(chat, 3)).toMatchObject({ files: [{ path: "src/app/deep/new.ts", change: "added" }, { path: "src/pages/index.html", change: "modified" }] });

    expect(checkpoints(agent.root)).toEqual([`refs/unframed/checkpoints/${agent.instance.id}/${chatId}/1`, `refs/unframed/checkpoints/${agent.instance.id}/${chatId}/3`]);
    expect(gitState(agent)).toEqual(before);

    const call = (turn: number) => ({ project: agent.project, id: agent.instance.id, chat: chatId, turn });
    expect((await agent.rpc.call("instances.checkpointChanges", call(3))).files).toEqual([
      { path: "src/app/deep/new.ts", change: "added" },
      { path: "src/pages/index.html", change: "modified" },
    ]);
    await expect(agent.rpc.call("instances.checkpointChanges", call(2))).rejects.toMatchObject({ code: "not_found" });

    expect((await agent.rpc.call("instances.rollBack", call(3))).files).toHaveLength(2);
    expect(await read(agent, "src/pages/index.html")).toBe("<h1>Hello, world</h1>\n");
    expect(existsSync(join(worktree, "src", "app"))).toBe(false);
    expect(await read(agent, "src/pages/pricing.html")).toBe("<h1>Pricing</h1>\n");
    expect(gitState(agent)).toEqual(before);

    expect((await agent.rpc.call("instances.checkpointChanges", call(1))).files).toEqual(codeChanged(chat, 1)?.files);
    await agent.rpc.call("instances.rollBack", call(1));
    expect(await read(agent, "src/pages/index.html")).toBe("<h1>Hello</h1>\n");
    expect(await read(agent, "notes.txt")).toBe("mine\n");
    expect(existsSync(join(worktree, "src", "pages", "pricing.html"))).toBe(false);
    expect(await read(agent, "cache/build.txt")).toBe("ignored\n");
    expect(await read(agent, ".unframed/mock-user.js")).toBe("export const user = {};\n");
    expect((await readFile(join(worktree, "media", "big.mov")))[0]).toBe(2);
    expect(gitState(agent)).toEqual(before);
    expect((await agent.rpc.call("instances.checkpointChanges", call(1))).files).toEqual([]);

    const watched = await agent.watch(chatId);
    const rolled = await watched.until((current) => current.activities.filter((activity) => activity.kind === CODE_ROLLED_BACK).length === 2, "both roll backs");
    await watched.close();
    const turnIds = rolled.activities.filter((activity) => activity.kind === CODE_ROLLED_BACK).map((activity) => activity.turnId);
    expect(turnIds).toEqual([rolled.turns[2]!.turnId, rolled.turns[0]!.turnId]);

    await agent.rpc.call("instances.remove", { project: agent.project, id: agent.instance.id, force: true });
    expect(checkpoints(agent.root)).toEqual([]);
    await expect(agent.rpc.call("instances.rollBack", call(1))).rejects.toMatchObject({ code: "conflict" });
  });

  it("rolls back past a git repository added inside the worktree and keeps a file the roll back makes ignored again", { timeout: 120_000 }, async () => {
    const ignore = ".env*\nnode_modules/\npackage-lock.json\ninstalled.txt\n";
    const agent = await startRepositoryAgent({}, {}, { ".gitignore": ignore });
    const { worktree } = agent.instance;
    await setupSettled(agent);
    await writeFile(join(worktree, ".env"), "SECRET=1\n");
    await agent.script("unignore", { when: "^unignore", turns: [{ text: "Done.", files: { ".gitignore": "node_modules/\npackage-lock.json\ninstalled.txt\n", "src/added.ts": "export const y = 2;\n" } }] });
    const chatId = await agent.createChat();
    await agent.send(chatId, "unignore the env", { selection: [agent.screen.id] });
    await agent.settled(chatId, 1);

    const nested = join(worktree, "vendor", "lib");
    await mkdir(nested, { recursive: true });
    git(nested, "init", "-q");
    await writeFile(join(nested, "lib.js"), "export {};\n");
    git(nested, "add", "lib.js");
    git(nested, "commit", "-q", "-m", "lib");

    const call = { project: agent.project, id: agent.instance.id, chat: chatId, turn: 1 };
    expect((await agent.rpc.call("instances.checkpointChanges", call)).files).toEqual(expect.arrayContaining([{ path: ".env", change: "added" }, { path: "vendor/lib", change: "added" }]));
    expect((await agent.rpc.call("instances.rollBack", call)).files).toEqual([
      { path: ".gitignore", change: "modified" },
      { path: "src/added.ts", change: "added" },
      { path: "vendor/lib", change: "added" },
    ]);
    expect(await read(agent, ".gitignore")).toBe(ignore);
    expect(await read(agent, ".env")).toBe("SECRET=1\n");
    expect(existsSync(join(worktree, "src", "added.ts"))).toBe(false);
    expect(existsSync(join(worktree, "vendor"))).toBe(false);
  });
});
