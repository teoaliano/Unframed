import { execFileSync } from "node:child_process";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { CODE_CHANGED } from "@unframed/domain";
import { createChat, engineChat, openChat, scriptFolder, sendThrough } from "./agent.ts";
import { expect, test } from "./fixtures.ts";
import { EDIT_SCRIPTS, screenShapes, withRepository } from "./screenHarness.ts";

test("a turn that edits a Screen's code lists the files on its recap card and rolls them back after a confirmation that names them", async ({ page }) => {
  const scripts = await scriptFolder(EDIT_SCRIPTS);
  await withRepository(page, { UNFRAMED_TEST_AGENT_SCRIPT: scripts }, async (engine, project) => {
    const [screen] = await screenShapes(engine, project);
    const rpc = await engine.rpc();
    const instance = await rpc.call("instances.status", { project, id: screen.props.instance });
    await rpc.close();
    const chatId = await createChat(engine, { title: "Heading" }, project);
    await sendThrough(engine, chatId, "Change the heading", [screen.id], project);
    await expect.poll(async () => (await engineChat(engine, chatId, project)).activities.some((activity) => activity.kind === CODE_CHANGED), { timeout: 30_000 }).toBe(true);

    const chat = await openChat(page, "Heading");
    const card = chat.getByTestId("recap-card");
    await expect(card.getByTestId("recap-toggle")).toContainText("2 files");
    await expect(card.getByTestId("recap-code-row")).toHaveText(["src/pages/index.html", "src/pages/pricing.htmlnew"]);
    await card.getByRole("button", { name: "Roll back code" }).click();
    const dialog = page.getByRole("alertdialog");
    await expect(dialog.getByRole("heading")).toHaveText("Roll back the code?");
    await expect(dialog).toContainText("This changes src/pages/index.html and src/pages/pricing.html, and drops any later edit to them.");
    await dialog.getByRole("button", { name: "Roll back" }).click();
    await expect(dialog).toHaveCount(0);
    await expect(card.getByTestId("recap-rolled-back")).toHaveText("Code rolled back");
    await expect(card.getByRole("button", { name: "Roll back code" })).toHaveCount(0);
    expect(await readFile(join(instance.worktree, "src", "pages", "index.html"), "utf8")).toBe("<h1>Hello</h1>\n");
    await expect(readFile(join(instance.worktree, "src", "pages", "pricing.html"), "utf8")).rejects.toThrow(/ENOENT/);
  });
});

test("a turn that changes both the canvas and the code names its two undo buttons apart", async ({ page }) => {
  const scripts = await scriptFolder(EDIT_SCRIPTS);
  await withRepository(page, { UNFRAMED_TEST_AGENT_SCRIPT: scripts }, async (engine, project) => {
    const [screen] = await screenShapes(engine, project);
    const chatId = await createChat(engine, { title: "Pricing" }, project);
    await sendThrough(engine, chatId, "Add a pricing note and page", [screen.id], project);
    await expect.poll(async () => (await engineChat(engine, chatId, project)).activities.some((activity) => activity.kind === CODE_CHANGED), { timeout: 30_000 }).toBe(true);

    const chat = await openChat(page, "Pricing");
    const card = chat.getByTestId("recap-card");
    await expect(card.getByRole("button", { name: "Revert canvas changes" })).toBeVisible();
    await expect(card.getByRole("button", { name: "Roll back code" })).toBeVisible();
    await expect(card.getByRole("button", { name: "Revert this turn" })).toHaveCount(0);
  });
});

test("the roll back confirmation names a git repository added inside the Instance and leaves it alone", async ({ page }) => {
  const scripts = await scriptFolder(EDIT_SCRIPTS);
  await withRepository(page, { UNFRAMED_TEST_AGENT_SCRIPT: scripts }, async (engine, project) => {
    const [screen] = await screenShapes(engine, project);
    const rpc = await engine.rpc();
    const instance = await rpc.call("instances.status", { project, id: screen.props.instance });
    await rpc.close();
    const chatId = await createChat(engine, { title: "Vendor" }, project);
    await sendThrough(engine, chatId, "Change the heading", [screen.id], project);
    await expect.poll(async () => (await engineChat(engine, chatId, project)).activities.some((activity) => activity.kind === CODE_CHANGED), { timeout: 30_000 }).toBe(true);
    const nested = join(instance.worktree, "vendor", "lib");
    await mkdir(nested, { recursive: true });
    await writeFile(join(nested, "lib.js"), "export {};\n");
    const identity = { ...process.env, GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1", GIT_AUTHOR_NAME: "Person", GIT_AUTHOR_EMAIL: "person@example.com", GIT_COMMITTER_NAME: "Person", GIT_COMMITTER_EMAIL: "person@example.com" };
    for (const args of [["init", "-q"], ["add", "lib.js"], ["commit", "-q", "-m", "lib"]]) execFileSync("git", args, { cwd: nested, env: identity });

    const chat = await openChat(page, "Vendor");
    await chat.getByTestId("recap-card").getByRole("button", { name: "Roll back code" }).click();
    const dialog = page.getByRole("alertdialog");
    await expect(dialog).toContainText("This changes src/pages/index.html and src/pages/pricing.html, and drops any later edit to them. Unframed leaves vendor/lib as it is, because it is a separate git repository.");
    await dialog.getByRole("button", { name: "Roll back" }).click();
    await expect(chat.getByTestId("recap-rolled-back")).toHaveText("Code rolled back");
    expect(await readFile(join(nested, "lib.js"), "utf8")).toBe("export {};\n");
  });
});
