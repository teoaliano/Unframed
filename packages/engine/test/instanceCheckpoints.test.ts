import { existsSync } from "node:fs";
import { chmod, mkdir, readdir, readFile, rm, utimes, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { checkpointRef, checkpointStorePath, CODE_CHANGED, CODE_ROLLED_BACK, type Chat } from "@unframed/domain";
import { describe, expect, it } from "vitest";
import { watchThread } from "./agent.ts";
import { git, repoEngineEnv } from "./gitRepos.ts";
import { makeTempDir, startEngine } from "./harness.ts";
import { startRepositoryAgent, type RepositoryAgent } from "./repositoryAgent.ts";
import { eventually } from "./video.ts";

const BIG = 6 * 1024 * 1024;

const codeChanged = (chat: Chat, turnCount: number): { files?: unknown } | undefined => {
  const turnId = chat.turns.find((turn) => turn.turnCount === turnCount)?.turnId;
  return chat.activities.find((activity) => activity.kind === CODE_CHANGED && activity.turnId === turnId)?.payload as { files?: unknown } | undefined;
};

const refsIn = (gitDir: string) =>
  git(gitDir, "--git-dir", gitDir, "for-each-ref", "--format=%(refname)", "refs/")
    .split("\n")
    .filter((line) => line !== "");

const storeOf = (agent: RepositoryAgent) => checkpointStorePath(agent.engine.dataDir, agent.project, agent.instance.id);

const checkpoints = (agent: RepositoryAgent) => (existsSync(storeOf(agent)) ? refsIn(storeOf(agent)) : []);

const unframedRefs = (root: string) => git(root, "for-each-ref", "--format=%(refname)", "refs/unframed/").split("\n").filter((line) => line !== "");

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

    expect(checkpoints(agent)).toEqual([`refs/unframed/checkpoints/${agent.instance.id}/${chatId}/1`, `refs/unframed/checkpoints/${agent.instance.id}/${chatId}/3`]);
    expect(unframedRefs(agent.root)).toEqual([]);
    expect(gitState(agent)).toEqual(before);
    const remote = join(await makeTempDir("unframed-mirror-"), "remote.git");
    git(agent.root, "init", "--bare", "-q", remote);
    git(agent.root, "push", "--mirror", "-q", remote);
    expect(refsIn(remote).filter((ref) => !ref.startsWith("refs/heads/"))).toEqual([]);
    const objectIn = (gitDir: string, ref: string) => {
      try {
        git(gitDir, "--git-dir", gitDir, "cat-file", "-e", git(storeOf(agent), "--git-dir", storeOf(agent), "rev-parse", ref).trim());
        return true;
      } catch {
        return false;
      }
    };
    expect(objectIn(join(agent.root, ".git"), checkpoints(agent)[0]!)).toBe(false);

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
    expect(existsSync(storeOf(agent))).toBe(false);
    await expect(agent.rpc.call("instances.rollBack", call(1))).rejects.toMatchObject({ code: "conflict" });
  });

  it("leaves a git repository added inside the worktree alone, names it, and keeps a file the roll back makes ignored again", { timeout: 120_000 }, async () => {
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
    expect((await agent.rpc.call("instances.checkpointChanges", call)).files).toEqual(expect.arrayContaining([{ path: ".env", change: "added" }, { path: "vendor/lib", change: "added", repository: true }]));
    expect((await agent.rpc.call("instances.rollBack", call)).files).toEqual([
      { path: ".gitignore", change: "modified" },
      { path: "src/added.ts", change: "added" },
    ]);
    expect(await read(agent, ".gitignore")).toBe(ignore);
    expect(await read(agent, ".env")).toBe("SECRET=1\n");
    expect(existsSync(join(worktree, "src", "added.ts"))).toBe(false);
    expect(await read(agent, "vendor/lib/lib.js")).toBe("export {};\n");
    expect(git(nested, "log", "--format=%s")).toBe("lib\n");
  });

  it("leaves the files of a nested repository alone when the turn removed its .git, and names it", { timeout: 120_000 }, async () => {
    const agent = await startRepositoryAgent();
    const { worktree } = agent.instance;
    await setupSettled(agent);
    const nested = join(worktree, "vendor", "lib");
    await mkdir(nested, { recursive: true });
    git(nested, "init", "-q");
    await writeFile(join(nested, "lib.js"), "export {};\n");
    git(nested, "add", "lib.js");
    git(nested, "commit", "-q", "-m", "lib");
    await agent.script("unwrap", { when: "^unwrap", turns: [{ text: "Done.", files: { "src/added.ts": "export const y = 2;\n" } }] });
    const chatId = await agent.createChat();
    await agent.send(chatId, "unwrap the vendor", { selection: [agent.screen.id] });
    await agent.settled(chatId, 1);
    await rm(join(nested, ".git"), { recursive: true, force: true });

    const call = { project: agent.project, id: agent.instance.id, chat: chatId, turn: 1 };
    expect((await agent.rpc.call("instances.checkpointChanges", call)).files).toEqual([
      { path: "src/added.ts", change: "added" },
      { path: "vendor/lib", change: "deleted", repository: true },
      { path: "vendor/lib/lib.js", change: "added" },
    ]);
    expect((await agent.rpc.call("instances.rollBack", call)).files).toEqual([{ path: "src/added.ts", change: "added" }]);
    expect(await read(agent, "vendor/lib/lib.js")).toBe("export {};\n");
    expect(existsSync(join(worktree, "src", "added.ts"))).toBe(false);
  });

  it("leaves a nested repository with no commit yet alone, names it, and still checkpoints the rest", { timeout: 120_000 }, async () => {
    const agent = await startRepositoryAgent();
    const { worktree } = agent.instance;
    await setupSettled(agent);
    const before = join(worktree, "vendor", "before");
    await mkdir(before, { recursive: true });
    git(before, "init", "-q");
    await writeFile(join(before, "before.js"), "export {};\n");
    await agent.script("edit", { when: "^edit", turns: [{ text: "Done.", files: { "src/added.ts": "export const y = 2;\n" } }] });
    const chatId = await agent.createChat();
    await agent.send(chatId, "edit the app", { selection: [agent.screen.id] });
    await agent.settled(chatId, 1);
    const watched = await agent.watch(chatId);
    const chat = await watched.until((current) => codeChanged(current, 1) !== undefined, "the turn's code changes");
    await watched.close();
    expect(codeChanged(chat, 1)?.files).toEqual([{ path: "src/added.ts", change: "added" }]);

    const after = join(worktree, "vendor", "after");
    await mkdir(after, { recursive: true });
    git(after, "init", "-q");
    await writeFile(join(after, "after.js"), "export {};\n");
    await writeFile(join(before, "before.js"), "export const changed = true;\n");

    const call = { project: agent.project, id: agent.instance.id, chat: chatId, turn: 1 };
    expect((await agent.rpc.call("instances.checkpointChanges", call)).files).toEqual([
      { path: "src/added.ts", change: "added" },
      { path: "vendor/after", change: "added", repository: true },
    ]);
    expect((await agent.rpc.call("instances.rollBack", call)).files).toEqual([{ path: "src/added.ts", change: "added" }]);
    expect(existsSync(join(worktree, "src", "added.ts"))).toBe(false);
    expect(await read(agent, "vendor/before/before.js")).toBe("export const changed = true;\n");
    expect(await read(agent, "vendor/after/after.js")).toBe("export {};\n");
    expect(existsSync(join(after, ".git"))).toBe(true);
  });

  it("starts the store's index afresh when git cannot use it", { timeout: 120_000 }, async () => {
    const agent = await startRepositoryAgent();
    await setupSettled(agent);
    await agent.script("edit", { when: "^edit", turns: [{ text: "Done.", files: { "src/added.ts": "export const y = 2;\n" } }] });
    const chatId = await agent.createChat();
    await agent.send(chatId, "edit the app", { selection: [agent.screen.id] });
    await agent.settled(chatId, 1);
    await writeFile(join(storeOf(agent), "index"), "not an index");

    const call = { project: agent.project, id: agent.instance.id, chat: chatId, turn: 1 };
    expect((await agent.rpc.call("instances.checkpointChanges", call)).files).toEqual([{ path: "src/added.ts", change: "added" }]);
  });

  it("makes the store once when two chats take an Instance's first checkpoints together", { timeout: 120_000 }, async () => {
    const agent = await startRepositoryAgent();
    await setupSettled(agent);
    await rm(storeOf(agent), { recursive: true, force: true });
    await agent.script("one", { when: "^one", turns: [{ text: "Done.", files: { "src/one.ts": "export const one = 1;\n" } }] });
    await agent.script("two", { when: "^two", turns: [{ text: "Done.", files: { "src/two.ts": "export const two = 2;\n" } }] });
    const [first, second] = await Promise.all([agent.createChat(), agent.createChat()]);
    await Promise.all([agent.send(first, "one", { selection: [agent.screen.id] }), agent.send(second, "two", { selection: [agent.screen.id] })]);
    await Promise.all([agent.settled(first, 1), agent.settled(second, 1)]);
    for (const chatId of [first, second]) {
      const watched = await agent.watch(chatId);
      await watched.until((chat) => codeChanged(chat, 1) !== undefined, "the turn's code changes");
      await watched.close();
    }
    expect(checkpoints(agent)).toEqual(expect.arrayContaining([checkpointRef(agent.instance.id, first, 1), checkpointRef(agent.instance.id, second, 1)]));
    expect((await readdir(join(storeOf(agent), ".."))).filter((name) => name.endsWith(".new"))).toEqual([]);
  });

  it("removes the Instance even when its checkpoint store cannot be removed", { timeout: 120_000 }, async () => {
    const agent = await startRepositoryAgent();
    await setupSettled(agent);
    await agent.script("edit", { when: "^edit", turns: [{ text: "Done.", files: { "src/added.ts": "export const y = 2;\n" } }] });
    const chatId = await agent.createChat();
    await agent.send(chatId, "edit the app", { selection: [agent.screen.id] });
    await agent.settled(chatId, 1);
    const objects = join(storeOf(agent), "objects");
    await chmod(objects, 0o555);
    try {
      expect(await agent.rpc.call("instances.remove", { project: agent.project, id: agent.instance.id, force: true })).toMatchObject({ state: "removed" });
      expect(existsSync(agent.instance.worktree)).toBe(false);
    } finally {
      await chmod(objects, 0o755);
    }
  });

  it("decides which added files are ignored only after removing the .gitignore files the turn added", { timeout: 120_000 }, async () => {
    const agent = await startRepositoryAgent({}, {}, { ".gitignore": "secret.txt\nnode_modules/\npackage-lock.json\ninstalled.txt\n" });
    const { worktree } = agent.instance;
    await setupSettled(agent);
    await mkdir(join(worktree, "sub", "deep"), { recursive: true });
    await writeFile(join(worktree, "sub", "secret.txt"), "KEY=1\n");
    await writeFile(join(worktree, "sub", "deep", "secret.txt"), "KEY=2\n");
    await agent.script("unignore", {
      when: "^unignore",
      turns: [{ text: "Done.", files: { "sub/.gitignore": "!secret.txt\n", "sub/deep/.gitignore": "!secret.txt\n", "sub/page.ts": "export const z = 3;\n" } }],
    });
    const chatId = await agent.createChat();
    await agent.send(chatId, "unignore the secrets", { selection: [agent.screen.id] });
    await agent.settled(chatId, 1);

    const call = { project: agent.project, id: agent.instance.id, chat: chatId, turn: 1 };
    expect((await agent.rpc.call("instances.checkpointChanges", call)).files.map((file) => file.path)).toEqual(["sub/.gitignore", "sub/deep/.gitignore", "sub/deep/secret.txt", "sub/page.ts", "sub/secret.txt"]);
    expect((await agent.rpc.call("instances.rollBack", call)).files).toEqual([
      { path: "sub/.gitignore", change: "added" },
      { path: "sub/deep/.gitignore", change: "added" },
      { path: "sub/page.ts", change: "added" },
    ]);
    expect(await read(agent, "sub/secret.txt")).toBe("KEY=1\n");
    expect(await read(agent, "sub/deep/secret.txt")).toBe("KEY=2\n");
    expect(existsSync(join(worktree, "sub", ".gitignore"))).toBe(false);
    expect(existsSync(join(worktree, "sub", "page.ts"))).toBe(false);
  });

  it("keeps the folders that were empty at the checkpoint and removes only the folders the turn's files emptied", { timeout: 120_000 }, async () => {
    const agent = await startRepositoryAgent();
    const { worktree } = agent.instance;
    await setupSettled(agent);
    await mkdir(join(worktree, "uploads"), { recursive: true });
    await mkdir(join(worktree, "tmp", "cache", "images"), { recursive: true });
    await mkdir(join(worktree, "drafts", "empty"), { recursive: true });
    await writeFile(join(worktree, "drafts", "note.md"), "draft\n");
    await agent.script("fill", {
      when: "^fill",
      turns: [{ text: "Filled.", files: { "uploads/avatar.txt": "a\n", "tmp/cache/images/one.txt": "b\n", "drafts/empty/two.txt": "c\n", "fresh/inner/three.txt": "d\n" } }],
    });
    const chatId = await agent.createChat();
    await agent.send(chatId, "fill the folders", { selection: [agent.screen.id] });
    await agent.settled(chatId, 1);

    const call = { project: agent.project, id: agent.instance.id, chat: chatId, turn: 1 };
    expect((await agent.rpc.call("instances.rollBack", call)).files.map((file) => file.path)).toEqual(["drafts/empty/two.txt", "fresh/inner/three.txt", "tmp/cache/images/one.txt", "uploads/avatar.txt"]);
    expect(await readdir(join(worktree, "uploads"))).toEqual([]);
    expect(await readdir(join(worktree, "tmp", "cache", "images"))).toEqual([]);
    expect(await readdir(join(worktree, "drafts", "empty"))).toEqual([]);
    expect(await read(agent, "drafts/note.md")).toBe("draft\n");
    expect(existsSync(join(worktree, "fresh"))).toBe(false);
  });

  it("prunes the checkpoints of turns Edit from here dropped, of deleted chats, and of turns a quit cut short", { timeout: 180_000 }, async () => {
    const agent = await startRepositoryAgent();
    await setupSettled(agent);
    await agent.script("edits", {
      when: "^edit",
      turns: [
        { text: "One.", files: { "src/one.ts": "export const one = 1;\n" } },
        { text: "Two.", files: { "src/two.ts": "export const two = 2;\n" } },
      ],
    });
    await agent.script("other", { when: "^other", turns: [{ text: "Other.", files: { "src/other.ts": "export const other = 1;\n" } }] });
    const kept = await agent.createChat();
    await agent.send(kept, "edit one", { selection: [agent.screen.id] });
    await agent.settled(kept, 1);
    await agent.send(kept, "edit two");
    await agent.settled(kept, 2);
    const deleted = await agent.createChat();
    await agent.send(deleted, "other edit", { selection: [agent.screen.id] });
    await agent.settled(deleted, 1);
    const ref = (chat: string, turn: number) => checkpointRef(agent.instance.id, chat, turn);
    expect(checkpoints(agent)).toEqual(expect.arrayContaining([ref(kept, 1), ref(kept, 2), ref(deleted, 1)]));

    await agent.dispatch({ type: "thread.checkpoint.revert", threadId: kept, turnCount: 1, restoreCanvas: false });
    await eventually(async () => !checkpoints(agent).includes(ref(kept, 2)), "the dropped turn's checkpoint to go");
    await agent.dispatch({ type: "thread.delete", threadId: deleted });
    await eventually(async () => !checkpoints(agent).includes(ref(deleted, 1)), "the deleted chat's checkpoint to go");
    expect(checkpoints(agent)).toEqual([ref(kept, 1)]);

    const store = storeOf(agent);
    git(store, "--git-dir", store, "update-ref", ref(kept, 7), ref(kept, 1));
    git(agent.root, "update-ref", "refs/unframed/checkpoints/old/chat/1", "HEAD");
    await writeFile(join(store, "unframed-index-a1b2"), "left by a crash");
    const hourAgo = new Date(Date.now() - 60 * 60 * 1000);
    await utimes(join(store, "unframed-index-a1b2"), hourAgo, hourAgo);
    await writeFile(join(store, "unframed-index-c3d4"), "in use");
    const crashed = `${store}.a1b2c3.new`;
    const making = `${store}.d4e5f6.new`;
    await mkdir(join(crashed, "objects"), { recursive: true });
    await utimes(crashed, hourAgo, hourAgo);
    await mkdir(join(making, "objects"), { recursive: true });
    expect((await agent.engine.stop()).code).toBe(0);
    const next = await startEngine({ dataDir: agent.engine.dataDir, env: await repoEngineEnv({ UNFRAMED_TEST_AGENT_SCRIPT: agent.scripts, UNFRAMED_TEST_CANVAS: "1" }) });
    try {
      const rpc = await next.rpc();
      const watched = watchThread(rpc.subscribe("orchestration.subscribeThread", { projectId: agent.project, threadId: kept }));
      await watched.until(() => true, "the snapshot");
      await eventually(async () => !refsIn(store).includes(ref(kept, 7)) && unframedRefs(agent.root).length === 0, "the cut-short turn's and the old checkpoints to go");
      await watched.close();
      expect(refsIn(store)).toEqual([ref(kept, 1)]);
      expect(existsSync(join(store, "unframed-index-a1b2"))).toBe(false);
      expect(existsSync(join(store, "unframed-index-c3d4"))).toBe(true);
      expect(existsSync(crashed)).toBe(false);
      expect(existsSync(making)).toBe(true);
      expect(unframedRefs(agent.root)).toEqual([]);
      expect((await rpc.call("instances.checkpointChanges", { project: agent.project, id: agent.instance.id, chat: kept, turn: 1 })).files.map((file) => file.path)).toEqual(["src/one.ts", "src/other.ts", "src/two.ts"]);
    } finally {
      await next.dispose();
    }
  });
});
