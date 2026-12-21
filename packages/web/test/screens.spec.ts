import { rename, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { git, makeRepo, repoEngineEnv } from "../../engine/test/gitRepos.ts";
import type { TestEngine } from "../../engine/test/engineProcess.ts";
import { openCanvas } from "./canvas.ts";
import { firstScreenId, instancesLive, putScreens, putShapes, reopen, saveSetup, screenShapes, screensReady, setupIdle, withRepository } from "./screenHarness.ts";
import { clickShape } from "./generation.ts";
import { expect, startHostedEngine, test } from "./fixtures.ts";
import { engineChat, engineChats, FIXTURES, openRail, promptBox, scriptFolder, tabs } from "./agent.ts";
import { applyScreenParametersInstruction, fixSetupWarningInstruction, NO_BRIDGE, setupRejection, suggestScreenParametersInstruction } from "@unframed/domain";

test("a new Repository's first Screen gets its picture, goes live through the proxy at / when selected, keeps its picture until first paint, and parks when let go", async ({ page }) => {
  await withRepository(page, { UNFRAMED_TEST_RENDERER: "ok" }, async (engine, project) => {
    const screen = page.locator("[data-testid=screen]");
    await expect(screen).toHaveCount(1);
    await expect(screen).toHaveAttribute("data-route", "/");
    await expect(screen).toHaveAttribute("data-picture", /^[a-f0-9]{40}$/, { timeout: 30_000 });
    await expect(screen.locator("[data-testid=screen-snapshot]")).toHaveCount(1);
    await expect(page.locator("[data-screen-of] iframe")).toHaveCount(0);

    await clickShape(page, (await screenShapes(engine, project))[0].id);
    const frame = page.locator("[data-screen-of] iframe[data-screen-frame]");
    await expect(frame).toHaveAttribute("src", /^http:\/\/127\.0\.0\.1:\d+\/$/, { timeout: 30_000 });
    await expect(frame).toHaveAttribute("sandbox", "allow-scripts allow-same-origin allow-forms allow-modals");
    await expect(frame).toHaveAttribute("allow", "");
    await expect(page.frameLocator("[data-screen-of] iframe[data-screen-frame]").getByRole("heading", { name: "Fake app" })).toBeVisible();
    await expect(screen).toHaveAttribute("data-painted", "true");
    await expect(frame).toHaveCSS("pointer-events", "auto");
    await expect(screen.locator("[data-testid=screen-snapshot]")).toHaveCSS("visibility", "hidden");

    await page.keyboard.press("Escape");
    await expect(screen).toHaveAttribute("data-tier", "parked");
    await expect(frame).toHaveCSS("pointer-events", "none");
    await expect(frame).toHaveCSS("visibility", "hidden");
    await expect(page.locator("[data-screen-of]")).toHaveCSS("visibility", "hidden");
    await expect(screen.locator("[data-testid=screen-snapshot]")).toHaveCount(1);
    expect((await screenShapes(engine, project))[0].props).toMatchObject({ route: "/", w: 1280, h: 800 });
  });
});

test("the canvas waits behind one loading state while its Screens' dev servers start, then shows them, each with its own progress underneath", async ({ page }) => {
  const slowInstall = async (root: string) => {
    await writeFile(join(root, "install.js"), 'setTimeout(() => require("node:fs").writeFileSync("installed.txt", "yes\\n"), 4000);\n');
    git(root, "commit", "-qam", "slow install");
  };
  await withRepository(
    page,
    {},
    async (engine, project) => {
      const screen = page.locator("[data-testid=screen]");
      const cover = page.getByTestId("screens-starting");
      await expect(cover.getByRole("status")).toHaveText("Installing dependencies…");
      await expect(page.locator(".tl-container[data-screens-ready]")).toHaveCount(0);
      const watermark = page.getByTestId("tl-watermark-unlicensed");
      const box = (await watermark.boundingBox())!;
      expect(await page.evaluate(({ x, y }) => !!document.elementFromPoint(x, y)?.closest("[data-testid=tl-watermark-unlicensed]"), { x: box.x + box.width / 2, y: box.y + box.height / 2 })).toBe(true);
      await expect(screen.locator("[data-testid=screen-overlay]")).toHaveText("Installing dependencies…");
      await expect(screen.locator("[data-testid=screen-overlay]")).toHaveCount(0, { timeout: 30_000 });
      await expect(cover).toHaveCount(0);
      await expect(page.locator(".tl-container[data-screens-ready]")).toHaveCount(1);
      await clickShape(page, await firstScreenId(engine, project));
      await expect(screen).toHaveAttribute("data-painted", "true", { timeout: 30_000 });
    },
    slowInstall,
    { whileStarting: true },
  );
});

test("reopening a canvas whose new branch is still installing covers it, live Screens included, until that server starts", async ({ page }) => {
  await withRepository(page, { UNFRAMED_TEST_RENDERER: "ok" }, async (engine, project, root) => {
    const [first] = await screenShapes(engine, project);
    const state = async (id: string) => {
      const rpc = await engine.rpc();
      try {
        return ((await rpc.call("instances.list", { project })).instances as any[]).find((instance) => instance.id === id)?.state;
      } finally {
        await rpc.close();
      }
    };
    await expect.poll(() => state(first.props.instance), { timeout: 30_000 }).toBe("live");
    await writeFile(join(root, "install.js"), 'setTimeout(() => require("node:fs").writeFileSync("installed.txt", "yes\\n"), 6000);\n');
    git(root, "commit", "-qam", "slow install");
    const rpc = await engine.rpc();
    const made = await rpc.call("instances.create", { project, branch: "try/slow" });
    await rpc.close();
    await putShapes(engine, project, [{ ...first, id: "shape:second", x: first.x + first.props.w + 80, props: { ...first.props, instance: made.id, title: made.branch } }]);
    await page.reload();
    const cover = page.getByTestId("screens-starting");
    await expect(cover.getByRole("status")).toHaveText("Installing dependencies…", { timeout: 30_000 });
    await expect.poll(() => state(first.props.instance)).toBe("live");
    const box = (await page.locator(`[id="${first.id}"]`).boundingBox())!;
    expect(await page.evaluate(({ x, y }) => !!document.elementFromPoint(x, y)?.closest("[data-testid=screens-starting]"), { x: box.x + box.width / 2, y: box.y + box.height / 2 })).toBe(true);
    await expect(cover).toHaveCount(0, { timeout: 60_000 });
  });
});

test("a Screen whose server fails shows the failure with the log's last lines", async ({ page }) => {
  await withRepository(page, { FAKE_DEV_EXIT_CODE: "1" }, async () => {
    const overlay = page.locator("[data-testid=screen] [data-testid=screen-overlay]");
    await expect(overlay).toHaveAttribute("data-overlay", "failed", { timeout: 30_000 });
    await expect(overlay).toContainText("The dev server exited with code 1");
    await expect(overlay.locator("[data-testid=screen-log]")).toContainText("fake dev server: giving up");
    await expect(page.getByTestId("screens-starting")).toHaveCount(0);
    await expect(overlay).toBeVisible();
  });
});

test("a failed dev server's log in the smallest Screen wraps its long lines and keeps its last line in view", async ({ page }) => {
  const line = "Error: Cannot find module /Users/someone/projects/my-app/node_modules/.pnpm/some-package@1.2.3/node_modules/some-package/dist/index.js";
  await withRepository(page, { FAKE_DEV_EXIT_CODE: "1", FAKE_DEV_EXIT_LINE: line }, async (engine, project) => {
    const [first] = await screenShapes(engine, project);
    await putShapes(engine, project, [{ ...first, props: { ...first.props, w: 240, h: 160 } }]);
    const overlay = page.locator("[data-testid=screen] [data-testid=screen-overlay]");
    await expect(overlay).toHaveAttribute("data-overlay", "failed", { timeout: 30_000 });
    const log = overlay.locator("[data-testid=screen-log]");
    await expect(log).toContainText("fake dev server: giving up");
    await expect
      .poll(() =>
        log.evaluate((element) => {
          const box = element.closest("[data-testid=screen-overlay]")!.getBoundingClientRect();
          const range = document.createRange();
          range.selectNodeContents(element);
          const lines = [...range.getClientRects()];
          const last = lines[lines.length - 1]!;
          return { wide: element.scrollWidth <= element.clientWidth, last: last.bottom <= box.bottom && last.top >= box.top, inside: lines.every((line) => line.right <= box.right + 0.5) };
        }),
      )
      .toEqual({ wide: true, last: true, inside: true });
  });
});

test("a Screen tags mocks and lists warnings from Setup, and says when its Instance is removed or its Repository is gone", async ({ page }) => {
  await withRepository(page, {}, async (engine, project, root) => {
    const screen = page.locator("[data-testid=screen]");
    saveSetup(engine, project, { mocks: ["mock user", "fixtures"], warnings: ["Payments are stubbed."] });
    await reopen(page, project);
    await expect(page.locator("[data-label-kind=screen]")).toContainText("⚠ 1");
    await expect(screen.getByTestId("screen-warnings-badge")).toHaveCount(0);
    await clickShape(page, (await screenShapes(engine, project))[0].id);
    const notes = page.getByTestId("screen-setup-notes");
    await expect(notes).toHaveAttribute("aria-label", "1 Setup warning");
    await notes.click();
    await expect(page.getByTestId("setup-note-warning")).toHaveText(["Payments are stubbed."]);
    await expect(page.getByTestId("setup-note-mocks")).toHaveText("Mocked: mock user · fixtures");
    await page.keyboard.press("Escape");

    const rpc = await engine.rpc();
    const shape = (await screenShapes(engine, project))[0];
    await rpc.call("instances.remove", { project, id: shape.props.instance, force: true });
    await rpc.close();
    await expect(screen.locator("[data-testid=screen-overlay]")).toHaveText("Worktree removed");
    await expect(page.locator("[data-screen-of] iframe")).toHaveCount(0);

    await rename(root, `${root}-moved`);
    await page.reload();
    await expect(screen.locator("[data-testid=screen-overlay]")).toHaveText("Repository not found");
  });
});

test("Setup's notes sit quietly beside the mocks; a warning can be handed to a new Setup chat or dismissed, and stays dismissed after a reload", async ({ page }) => {
  await withRepository(page, { UNFRAMED_TEST_AGENT_SCRIPT: FIXTURES }, async (engine, project) => {
    const OAUTH = "OAuth only works on localhost:3000";
    saveSetup(engine, project, { mocks: ["mock user"], notes: ["Each Instance needs two free ports."], warnings: [] });
    await reopen(page, project);
    const label = page.locator("[data-label-kind=screen]");
    await expect(label).not.toContainText("⚠");
    const [first] = await screenShapes(engine, project);
    await clickShape(page, first.id);
    const notes = page.getByTestId("screen-setup-notes");
    await expect(notes).toHaveAttribute("aria-label", "From Setup");
    await notes.click();
    await expect(page.getByTestId("setup-note")).toHaveText(["Each Instance needs two free ports."]);
    await expect(page.getByTestId("setup-warning")).toHaveCount(0);
    await page.keyboard.press("Escape");

    saveSetup(engine, project, { mocks: ["mock user"], notes: ["Each Instance needs two free ports."], warnings: [OAUTH] });
    await reopen(page, project);
    await expect(label).toContainText("⚠ 1");
    await clickShape(page, first.id);
    await expect(notes).toHaveAttribute("aria-label", "1 Setup warning");
    await notes.click();
    const warning = page.getByTestId("setup-warning");
    await expect(warning.getByTestId("setup-note-warning")).toHaveText(OAUTH);
    await setupIdle(engine, project);
    await warning.getByRole("button", { name: "Fix with agent" }).click();
    await expect.poll(async () => (await engineChats(engine, project)).filter((chat) => chat.title === "Setup").length, { timeout: 10_000 }).toBe(2);
    const { repository } = await (await engine.rpc()).call("repositories.read", { project });
    const fixChat = await engineChat(engine, repository!.setupChat!, project);
    expect(fixChat.messages[0]).toMatchObject({ role: "user", text: fixSetupWarningInstruction(OAUTH) });

    if (await page.getByTestId("setup-warning").count() === 0) await notes.click();
    await page.getByTestId("setup-warning").getByRole("button", { name: "Dismiss" }).click();
    await expect(notes).toHaveAttribute("aria-label", "From Setup");
    await expect(label).not.toContainText("⚠");
    await reopen(page, project);
    await expect(page.locator("[data-label-kind=screen]")).not.toContainText("⚠");
    await clickShape(page, first.id);
    await expect(page.getByTestId("screen-setup-notes")).toHaveAttribute("aria-label", "From Setup");
  });
});

test("Fix with agent on a second warning while Setup is still working on the first goes into the same Setup chat", async ({ page }) => {
  const PORTS = "Each Instance needs two free ports.";
  const KEYS = "Generations stay off until a key is set.";
  const scripts = await scriptFolder({
    setup: { when: "^Set up this Repository", turns: [{ text: "Looking." }] },
    fix: {
      when: "^Fix this warning from Setup",
      turns: [{ question: { questions: [{ id: "go", header: "Go", question: "Go on?", options: [{ label: "Yes", description: "" }, { label: "No", description: "" }], multiSelect: false }] }, text: "Looked at both." }],
    },
  });
  await withRepository(page, { UNFRAMED_TEST_AGENT_SCRIPT: scripts }, async (engine, project) => {
    saveSetup(engine, project, { warnings: [PORTS, KEYS] });
    await reopen(page, project);
    await clickShape(page, (await screenShapes(engine, project))[0].id);
    const notes = page.getByTestId("screen-setup-notes");
    await expect(notes).toHaveAttribute("aria-label", "2 Setup warnings");
    const fix = async (warning: string) => {
      if ((await page.getByTestId("setup-warning").count()) === 0) await notes.click();
      await page.getByTestId("setup-warning").filter({ hasText: warning }).getByRole("button", { name: "Fix with agent" }).click();
    };
    await setupIdle(engine, project);
    await fix(PORTS);
    await expect.poll(async () => (await engineChats(engine, project)).filter((chat) => chat.title === "Setup").length, { timeout: 10_000 }).toBe(2);
    await fix(KEYS);
    const rpc = await engine.rpc();
    const { repository } = await rpc.call("repositories.read", { project });
    await rpc.close();
    await expect
      .poll(async () => (await engineChat(engine, repository!.setupChat!, project)).messages.filter((message) => message.role === "user").map((message) => message.text), { timeout: 10_000 })
      .toEqual([fixSetupWarningInstruction(PORTS), fixSetupWarningInstruction(KEYS)]);
    expect((await engineChats(engine, project)).filter((chat) => chat.title === "Setup")).toHaveLength(2);
    expect(repository?.status).toBe("ready");
  });
});

test("a Repository whose folder moved says so on its Screens, and Locate Repository… finds it again", async ({ page }) => {
  const root = await makeRepo("My App");
  const moved = `${root}-moved`;
  const engine = await startHostedEngine({ env: await repoEngineEnv({ UNFRAMED_TEST_PICK_FOLDER: moved }) });
  try {
    const rpc = await engine.rpc();
    await rpc.call("repositories.add", { path: root });
    await rpc.call("preferences.set", { key: "project.active", value: "my-app" });
    await rpc.close();
    await rename(root, moved);
    await openCanvas(page, engine, "my-app");
    const screen = page.locator("[data-testid=screen]");
    await expect(screen.locator("[data-testid=screen-overlay]")).toHaveText("Repository not found");

    await page.getByRole("button", { name: "All projects" }).click();
    await expect(page.getByRole("menuitem", { name: "Run Setup again" })).toHaveCount(0);
    await page.getByRole("menuitem", { name: "Locate Repository…" }).click();
    await expect(page.getByText(`Found the Repository at ${moved}.`)).toBeVisible();
    await expect(screen.locator("[data-testid=screen-overlay]")).toHaveCount(0);
    await expect(page.getByRole("menu")).toHaveCount(0);
    await instancesLive(engine, "my-app");
    await screensReady(page, "my-app");
    await clickShape(page, (await screenShapes(engine, "my-app"))[0].id);
    await expect(page.frameLocator("[data-screen-of] iframe[data-screen-frame]").getByRole("heading", { name: "Fake app" })).toBeVisible({ timeout: 30_000 });
    await page.getByRole("button", { name: "All projects" }).click();
    await expect(page.getByRole("menuitem", { name: "Locate Repository…" })).toHaveCount(0);
  } finally {
    await engine.dispose();
  }
});

test("a selected Screen opens in the browser and changes viewport", async ({ page }) => {
  await withRepository(page, {}, async (engine, project) => {
    const screen = page.locator("[data-testid=screen]");
    await clickShape(page, await firstScreenId(engine, project));
    await expect(screen).toHaveAttribute("data-painted", "true", { timeout: 30_000 });

    const popup = page.waitForEvent("popup");
    await page.getByRole("button", { name: "Open in browser" }).click();
    expect((await popup).url()).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/$/);

    await page.getByTestId("screen-viewport").click();
    await page.getByRole("menuitemradio", { name: /Phone/ }).click();
    await expect.poll(async () => (await screenShapes(engine, project))[0].props).toMatchObject({ route: "/", w: 390, h: 844 });
  });
});

test("every row of a Screen's Viewport menu keeps its name, size and check mark inside the row's content box", async ({ page }) => {
  await withRepository(page, {}, async (engine, project) => {
    await clickShape(page, await firstScreenId(engine, project));
    await page.getByTestId("screen-viewport").click();
    const rows = page.getByRole("menuitemradio");
    await expect(rows.first()).toBeVisible();
    const spills = await rows.evaluateAll((items) =>
      items.flatMap((item) => {
        const style = getComputedStyle(item);
        const box = item.getBoundingClientRect();
        const left = box.left + parseFloat(style.borderLeftWidth) + parseFloat(style.paddingLeft);
        const right = box.right - parseFloat(style.borderRightWidth) - parseFloat(style.paddingRight);
        return [...item.querySelectorAll("*")].filter((child) => {
          const inner = child.getBoundingClientRect();
          return inner.width > 0 && (inner.left < left - 0.5 || inner.right > right + 0.5);
        }).map((child) => `${item.textContent} ${child.tagName}.${child.getAttribute("class")}`);
      }),
    );
    expect(spills).toEqual([]);
  });
});

test("New branch and worktree makes a named branch from the Screen's branch, with a Screen beside it; Open another branch starts from a picked base", async ({ page }) => {
  await withRepository(page, {}, async (engine, project, root) => {
    git(root, "branch", "feature/login");
    const screens = page.locator("[data-testid=screen]");
    const [first] = await screenShapes(engine, project);
    await clickShape(page, first.id);
    await expect(screens.first()).toHaveAttribute("data-painted", "true", { timeout: 30_000 });

    await page.getByTestId("screen-branch").click();
    await page.getByRole("menuitem", { name: /New branch and worktree/ }).click();
    const name = page.getByRole("textbox", { name: "Branch name" });
    await expect(name).toHaveValue(`${first.props.title}-2`);
    await name.fill("try/darker");
    await page.getByRole("button", { name: "Create branch" }).click();
    await expect(screens).toHaveCount(2);
    await expect.poll(async () => (await screenShapes(engine, project)).length).toBe(2);
    const forked = (await screenShapes(engine, project)).find((shape) => shape.id !== first.id);
    expect(forked).toMatchObject({ x: first.x + 1280 + 80, y: first.y, props: { route: "/", w: 1280, h: 800, title: "try/darker" } });
    const rpc = await engine.rpc();
    const made = await rpc.call("instances.status", { project, id: forked.props.instance });
    expect(made).toMatchObject({ branch: "try/darker", baseRef: first.props.title });

    await page.getByTestId("screen-branch").click();
    await page.getByRole("menuitem", { name: /Open another branch/ }).click();
    await page.getByRole("combobox", { name: "Base branch" }).click();
    await page.getByRole("option", { name: "feature/login" }).click();
    await page.getByRole("button", { name: "Open branch" }).click();
    await expect.poll(async () => (await screenShapes(engine, project)).length).toBe(3);
    const instances = (await rpc.call("instances.list", { project })).instances;
    expect(instances.find((instance) => instance.baseRef === "feature/login")?.branch).toMatch(/^unframed\//);
    await rpc.close();
  });
});

test("a selected Screen's branch chip counts its changes, lists them and commits them", async ({ page }) => {
  const identity = { GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1", GIT_AUTHOR_NAME: "Person", GIT_AUTHOR_EMAIL: "person@example.com", GIT_COMMITTER_NAME: "Person", GIT_COMMITTER_EMAIL: "person@example.com" };
  await withRepository(page, identity, async (engine, project) => {
    const [first] = await screenShapes(engine, project);
    const rpc = await engine.rpc();
    const instance = await rpc.call("instances.status", { project, id: first.props.instance });
    await rpc.close();
    await writeFile(join(instance.worktree, "src", "pages", "pricing.html"), "<h1>Pricing</h1>\n");
    await clickShape(page, first.id);

    await expect(page.getByTestId("screen-branch-changes")).toHaveText("1", { timeout: 15_000 });
    await page.getByTestId("screen-branch").click();
    await page.getByRole("menuitem", { name: "Changes (1)" }).click();
    await expect(page.getByTestId("changed-file")).toHaveText(["src/pages/pricing.html+1 −0"]);
    await page.getByRole("button", { name: "Commit", exact: true }).click();
    await expect(page.getByTestId("git-action-result")).toHaveText('Committed "Update src/pages/pricing.html".');
    await expect(page.getByTestId("changed-file")).toHaveText(["src/pages/pricing.html+1 −0"]);
    expect(git(instance.worktree, "log", "-1", "--format=%s")).toBe("Update src/pages/pricing.html\n");
    await page.getByRole("button", { name: "Commit", exact: true }).click();
    await expect(page.getByText("There is nothing to commit on this branch.")).toBeVisible();
  });
});

test("Screens of one Instance keep their own Parameters through the bridge, and Apply asks the agent to write them in that Instance's worktree", async ({ page }) => {
  await withRepository(page, { UNFRAMED_TEST_AGENT_SCRIPT: FIXTURES }, async (engine, project) => {
    const [first] = await screenShapes(engine, project);
    await putScreens(page, engine, project, [
      { ...first, props: { ...first.props, route: "/dials", dials: { accent: "#00ff00" } } },
      { ...first, id: "shape:second", x: first.x, y: first.y + 900, props: { ...first.props, route: "/dials", dials: { accent: "#0000ff" } } },
    ]);
    await expect(page.locator("[data-testid=screen]")).toHaveCount(2);
    await page.keyboard.press("Shift+1");
    await clickShape(page, first.id);
    await expect(page.locator(`[data-shape-id="${first.id}"] [data-testid=screen]`)).toHaveAttribute("data-painted", "true", { timeout: 30_000 });
    await clickShape(page, "shape:second");
    await expect(page.locator('[data-shape-id="shape:second"] [data-testid=screen]')).toHaveAttribute("data-painted", "true", { timeout: 30_000 });
    const frames = page.locator("[data-screen-of] iframe[data-screen-frame]");
    await expect(frames).toHaveCount(2);
    await expect(page.frameLocator(`[data-screen-of="${first.id}"] iframe[data-screen-frame]`).locator("#title")).toHaveAttribute("data-accent", "#00ff00");
    await expect(page.frameLocator('[data-screen-of="shape:second"] iframe[data-screen-frame]').locator("#title")).toHaveAttribute("data-accent", "#0000ff");

    await clickShape(page, first.id);
    await page.getByTestId("selection-toolbar").getByRole("button", { name: "Parameters" }).click();
    const panel = page.getByTestId("artifact-parameters-panel");
    await expect(panel.getByRole("textbox", { name: "Accent color value" })).toHaveValue("#00ff00");
    await panel.getByRole("button", { name: "Apply" }).click();
    await expect(panel.getByRole("button", { name: "Sent" })).toBeVisible({ timeout: 10_000 });
    const rpc = await engine.rpc();
    const instance = await rpc.call("instances.status", { project, id: first.props.instance });
    await rpc.close();
    const chats = (await engineChats(engine, project)).filter((chat) => chat.title !== "Setup");
    expect(chats).toHaveLength(1);
    expect((await engineChat(engine, chats[0]!.id, project)).messages.filter((message) => message.role === "user").map((message) => message.text)).toEqual([applyScreenParametersInstruction({ route: "/dials", branch: instance.branch, worktree: instance.worktree, name: "Look", values: { accent: "#00ff00" } })]);
  });
});

test("a Screen whose page did not load the bridge says in one line why it has no Parameters", async ({ page }) => {
  await withRepository(page, {}, async (engine, project) => {
    const [first] = await screenShapes(engine, project);
    await putScreens(page, engine, project, [{ ...first, props: { ...first.props, route: "/headless" } }]);
    const screen = page.locator("[data-testid=screen]");
    await clickShape(page, first.id);
    await expect(screen).toHaveAttribute("data-painted", "true", { timeout: 30_000 });
    await page.getByTestId("selection-toolbar").getByRole("button", { name: "Parameters" }).click();
    await expect(page.getByTestId("artifact-parameters-panel").getByTestId("parameters-note")).toHaveText(NO_BRIDGE);
  });
});

test("Suggest parameters on a Screen whose page has none asks the agent to choose them, in a chat tagged with that Screen", async ({ page }) => {
  await withRepository(page, { UNFRAMED_TEST_AGENT_SCRIPT: FIXTURES }, async (engine, project) => {
    const [first] = await screenShapes(engine, project);
    await putScreens(page, engine, project, [{ ...first, props: { ...first.props, route: "/plain" } }]);
    await clickShape(page, first.id);
    await expect(page.locator("[data-testid=screen]")).toHaveAttribute("data-painted", "true", { timeout: 30_000 });
    await page.getByTestId("selection-toolbar").getByRole("button", { name: "Parameters" }).click();
    const panel = page.getByTestId("artifact-parameters-panel");
    await expect(panel.getByTestId("parameters-note")).toHaveText("No parameters yet.");
    await panel.getByRole("button", { name: "Add a parameter" }).click();
    await expect(panel.getByRole("button", { name: "Suggest parameters" })).toHaveCount(0);
    await panel.getByRole("button", { name: "Add a parameter" }).click();
    await panel.getByRole("button", { name: "Suggest parameters" }).click();
    const rpc = await engine.rpc();
    const instance = await rpc.call("instances.status", { project, id: first.props.instance });
    await rpc.close();
    await expect.poll(async () => (await engineChats(engine, project)).filter((chat) => chat.title !== "Setup").length, { timeout: 10_000 }).toBe(1);
    const [chat] = (await engineChats(engine, project)).filter((chat) => chat.title !== "Setup");
    expect(chat!.tags).toEqual([first.id]);
    await expect
      .poll(async () => (await engineChat(engine, chat!.id, project)).messages.filter((message) => message.role === "user").map((message) => message.text))
      .toEqual([suggestScreenParametersInstruction({ route: "/plain", branch: instance.branch, worktree: instance.worktree })]);
  });
});

test("a page that declares an empty set of Parameters offers Suggest parameters, as a page without any does", async ({ page }) => {
  await withRepository(page, {}, async (engine, project) => {
    const [first] = await screenShapes(engine, project);
    await putScreens(page, engine, project, [{ ...first, props: { ...first.props, route: "/dials-empty" } }]);
    await clickShape(page, first.id);
    await expect(page.locator("[data-testid=screen]")).toHaveAttribute("data-painted", "true", { timeout: 30_000 });
    await page.getByTestId("selection-toolbar").getByRole("button", { name: "Parameters" }).click();
    const panel = page.getByTestId("artifact-parameters-panel");
    await expect(panel.getByRole("textbox", { name: "Accent color value" })).toHaveValue("#ff0000");
    const app = page.frameLocator(`[data-screen-of="${first.id}"] iframe[data-screen-frame]`);
    await app.locator("#empty").evaluate((button: HTMLElement) => button.click());
    await expect(panel.getByRole("textbox", { name: "Accent color value" })).toHaveCount(0);
    await expect(panel.getByTestId("parameters-note")).toHaveText("No parameters yet.");
    await expect(panel.getByRole("button", { name: "Suggest parameters" })).toBeVisible();
    await expect(panel.getByRole("button", { name: "Apply" })).toHaveCount(0);
  });
});

test("the Parameters panel, floating or docked, never covers the Screen's toolbar", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await withRepository(page, {}, async (engine, project) => {
    const [first] = await screenShapes(engine, project);
    await putScreens(page, engine, project, [{ ...first, props: { ...first.props, route: "/dials-many" } }]);
    await clickShape(page, first.id);
    await expect(page.locator("[data-testid=screen]")).toHaveAttribute("data-painted", "true", { timeout: 30_000 });
    const toolbar = page.getByTestId("selection-toolbar");
    await toolbar.getByRole("button", { name: "Parameters" }).click();
    const panel = page.getByTestId("artifact-parameters-panel");
    await expect(panel.getByRole("slider", { name: "Token30" })).toBeAttached();
    const uncovered = () =>
      toolbar.evaluate((bar) =>
        [...bar.querySelectorAll("button")].every((button) => {
          const box = button.getBoundingClientRect();
          const hit = document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2);
          return button.contains(hit) || (button.disabled && bar.contains(hit));
        }),
      );
    await expect.poll(uncovered).toBe(true);
    await panel.getByRole("button", { name: "Dock parameters to the right" }).click();
    await expect(panel).toHaveAttribute("data-shown", "dock");
    await panel.evaluate((element) => Promise.all(element.getAnimations().map((animation) => animation.finished)));
    await expect.poll(uncovered).toBe(true);
  });
});

test("docking Parameters beside a low right-hand Screen moves its toolbar left, still just above the Screen", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await withRepository(page, {}, async (engine, project) => {
    const [first] = await screenShapes(engine, project);
    const low = { ...first, id: "shape:low", x: first.x + first.props.w + 160, y: first.y + first.props.h + 200, props: { ...first.props, route: "/plain" } };
    await putScreens(page, engine, project, [{ ...first, props: { ...first.props, route: "/plain" } }, low]);
    const lowShape = page.locator("[data-shape-id='shape:low']");
    await expect(lowShape).toBeAttached();
    await page.keyboard.press("Shift+1");
    let last = "";
    await expect
      .poll(async () => {
        const box = await lowShape.boundingBox();
        const now = JSON.stringify(box);
        const settled = box !== null && box.width < 700 && now === last;
        last = now;
        return settled;
      })
      .toBe(true);
    await clickShape(page, "shape:low");
    const screen = page.locator("[data-shape-id='shape:low'] [data-testid=screen]");
    await expect(screen).toHaveAttribute("data-painted", "true", { timeout: 30_000 });
    const toolbar = page.getByTestId("selection-toolbar");
    await toolbar.getByRole("button", { name: "Parameters" }).click();
    const panel = page.getByTestId("artifact-parameters-panel");
    await panel.getByRole("button", { name: "Dock parameters to the right" }).click();
    await expect(panel).toHaveAttribute("data-shown", "dock");
    await panel.evaluate((element) => Promise.all(element.getAnimations().map((animation) => animation.finished)));
    const drawer = (await panel.boundingBox())!;
    await expect
      .poll(async () => {
        const bar = (await toolbar.boundingBox())!;
        const top = (await screen.boundingBox())!.y;
        return bar.x + bar.width <= drawer.x && bar.y + bar.height <= top && top - (bar.y + bar.height) <= 24;
      })
      .toBe(true);
  });
});

test("a page that disposes its Parameters on leaving takes them out of the panel, which offers Suggest parameters again", async ({ page }) => {
  await withRepository(page, {}, async (engine, project) => {
    const [first] = await screenShapes(engine, project);
    await putScreens(page, engine, project, [{ ...first, props: { ...first.props, route: "/dials-leave" } }]);
    await clickShape(page, first.id);
    await expect(page.locator("[data-testid=screen]")).toHaveAttribute("data-painted", "true", { timeout: 30_000 });
    await page.getByTestId("selection-toolbar").getByRole("button", { name: "Parameters" }).click();
    const panel = page.getByTestId("artifact-parameters-panel");
    await expect(panel.getByRole("textbox", { name: "Accent color value" })).toHaveValue("#ff0000");
    await expect(panel.getByRole("button", { name: "Suggest parameters" })).toHaveCount(0);
    const app = page.frameLocator(`[data-screen-of="${first.id}"] iframe[data-screen-frame]`);
    await app.locator("#leave").evaluate((button: HTMLElement) => button.click());
    await expect(app.locator("#title")).toHaveText("Elsewhere");
    await expect(panel.getByTestId("parameters-note")).toHaveText("No parameters yet.");
    await expect(panel.getByRole("button", { name: "Suggest parameters" })).toBeVisible();
  });
});

const SAVE = { name: "setup_save", input: { runCommand: "npm run dev", packageManager: "npm", files: [], mocks: ["mock user"], warnings: [] } };

test("Setup proposes done in its chat: Not yet sends the person's note back, and Looks right closes Setup", async ({ page }) => {
  const scripts = await scriptFolder({
    setup: {
      when: "^Set up this Repository",
      turns: [
        { text: "The Screen shows the app. Check it, please.", tools: [SAVE] },
        { text: "Added the header back.", tools: [SAVE] },
      ],
    },
  });
  await withRepository(page, { UNFRAMED_TEST_AGENT_SCRIPT: scripts }, async (engine, project) => {
    const panel = await openRail(page);
    await tabs(page).filter({ hasText: "Setup" }).click();
    const card = panel.getByTestId("setup-card");
    await expect(card).toHaveAttribute("data-kind", "proposed", { timeout: 30_000 });
    await expect(card.getByRole("heading")).toHaveText("Does the Screen show your app?");

    await card.getByRole("button", { name: "Not yet" }).click();
    await card.getByRole("textbox", { name: "What is still wrong" }).fill("The header is missing.");
    await card.getByRole("button", { name: "Send to Setup" }).click();
    await expect(panel.getByTestId("message-text").last()).toHaveText(setupRejection("The header is missing."));
    await expect(panel.getByText("Added the header back.")).toBeVisible({ timeout: 30_000 });
    await expect(card).toHaveAttribute("data-kind", "proposed");

    await card.getByRole("button", { name: "Looks right" }).click();
    await expect(panel.getByTestId("setup-card")).toHaveCount(0);
    const rpc = await engine.rpc();
    const { repository } = await rpc.call("repositories.read", { project });
    await rpc.close();
    expect(repository).toMatchObject({ status: "ready", setupChat: null });
  });
});

test("Setup's Not yet moves focus into its reply box, so typing lands there and not in the composer", async ({ page }) => {
  const scripts = await scriptFolder({ setup: { when: "^Set up this Repository", turns: [{ text: "The Screen shows the app. Check it, please.", tools: [SAVE] }] } });
  await withRepository(page, { UNFRAMED_TEST_AGENT_SCRIPT: scripts }, async () => {
    const panel = await openRail(page);
    await tabs(page).filter({ hasText: "Setup" }).click();
    const card = panel.getByTestId("setup-card");
    await expect(card).toHaveAttribute("data-kind", "proposed", { timeout: 30_000 });
    await promptBox(panel).click();
    await card.getByRole("button", { name: "Not yet" }).click();
    await page.keyboard.type("The header is missing.");
    await expect(card.getByRole("textbox", { name: "What is still wrong" })).toHaveValue("The header is missing.");
    await expect(promptBox(panel)).toHaveText("");
  });
});

test("Setup's login request shows in its chat until the person says they are logged in", async ({ page }) => {
  const scripts = await scriptFolder({
    setup: { when: "^Set up this Repository", turns: [{ text: "Thanks, the session works.", tools: [{ name: "ask_login", input: { message: "Log in to Acme with your work account." } }] }] },
  });
  await withRepository(page, { UNFRAMED_TEST_AGENT_SCRIPT: scripts }, async () => {
    const panel = await openRail(page);
    await tabs(page).filter({ hasText: "Setup" }).click();
    const card = panel.getByTestId("setup-card");
    await expect(card).toHaveAttribute("data-kind", "login", { timeout: 30_000 });
    await expect(card).toContainText("Log in to Acme with your work account.");
    await card.getByRole("button", { name: "I'm logged in" }).click();
    await expect(panel.getByText("Thanks, the session works.")).toBeVisible({ timeout: 30_000 });
    await expect(panel.getByTestId("setup-card")).toHaveCount(0);
  });
});

test("a Screen with no run command yet shows Setup waiting for an answer, then that Setup has not found one, instead of a failure", async ({ page }) => {
  const scripts = await scriptFolder({
    setup: {
      when: "^Set up this Repository",
      turns: [
        {
          question: { questions: [{ id: "run", header: "Run", question: "Which folder holds the app?", options: [{ label: "web", description: "" }, { label: "app", description: "" }], multiSelect: false }] },
          text: "I could not find a dev server there either.",
        },
      ],
    },
  });
  const noRunScript = async (root: string) => {
    await writeFile(join(root, "package.json"), '{ "name": "fake-app", "private": true }\n');
    git(root, "commit", "-qam", "no dev script");
  };
  await withRepository(
    page,
    { UNFRAMED_TEST_AGENT_SCRIPT: scripts },
    async () => {
      const overlay = page.locator("[data-testid=screen] [data-testid=screen-overlay]");
      await expect(overlay).toHaveAttribute("data-overlay", "waiting", { timeout: 30_000 });
      await expect(overlay).toContainText("Setup needs your answer");
      await expect(overlay.getByTestId("screen-overlay-detail")).toHaveText("Reply in the Setup chat to keep it going.");

      const panel = await openRail(page);
      await tabs(page).filter({ hasText: "Setup" }).click();
      await panel.getByTestId("question-panel").getByRole("radio", { name: /web/ }).click();
      await panel.getByRole("button", { name: "Submit answer" }).click();
      await expect(panel.getByText("I could not find a dev server there either.")).toBeVisible({ timeout: 30_000 });
      await expect(overlay).toContainText("Setup has not found how to run this repository yet");
      await expect(overlay.getByTestId("screen-overlay-detail")).toHaveText("Open the Setup chat to keep it going.");
    },
    noRunScript,
  );
});

test("a selected Screen's page stays on its frame when the page scrolls something into view while the Screen runs past the canvas's edge", async ({ page }) => {
  await withRepository(page, {}, async (engine, project) => {
    const id = await firstScreenId(engine, project);
    const screen = page.locator("[data-testid=screen]");
    await clickShape(page, id);
    await expect(screen).toHaveAttribute("data-painted", "true", { timeout: 30_000 });
    const slot = screen.locator("[data-screen-slot]");
    const frame = page.locator(`[data-screen-of="${id}"] iframe[data-screen-frame]`);
    const placed = async () => {
      const [want, got] = [await slot.boundingBox(), await frame.boundingBox()];
      return want !== null && got !== null && Math.abs(want.x - got.x) < 1 && Math.abs(want.y - got.y) < 1;
    };

    const box = (await screen.boundingBox())!;
    await page.mouse.move(box.x - 20, box.y - 20);
    await page.mouse.wheel(-Math.round(box.width * 0.6), -Math.round(box.height * 0.6));
    await expect.poll(async () => (await slot.boundingBox())!.x).toBeGreaterThan(box.x + box.width * 0.5);
    await expect.poll(placed).toBe(true);

    const app = page.frames().find((each) => each.url().startsWith("http://127.0.0.1:"))!;
    await app.evaluate(() => document.querySelector("h1")!.scrollIntoView({ block: "center", inline: "center" }));
    await page.waitForTimeout(200);
    expect(await placed()).toBe(true);
    const scrolled = await page.locator(`[data-screen-frames="${project}"]`).evaluate((layer) => {
      const found: string[] = [];
      for (let at: Element | null = layer; at !== null; at = at.parentElement) if (at.scrollLeft !== 0 || at.scrollTop !== 0) found.push(at.tagName);
      return found;
    });
    expect(scrolled).toEqual([]);
  });
});

test("a clicked Screen takes input once the click's hold ends, without a second wait on top of it", async ({ page }) => {
  await withRepository(page, {}, async (engine, project) => {
    const id = await firstScreenId(engine, project);
    await clickShape(page, id);
    await expect(page.locator(`[data-screen-of="${id}"] iframe[data-screen-frame][data-interactive=true]`)).toHaveCount(1, { timeout: 30_000 });
    await page.keyboard.press("Escape");
    await page.keyboard.press("Escape");
    await expect(page.locator(`[data-screen-of="${id}"] iframe[data-screen-frame][data-interactive=true]`)).toHaveCount(0);
    await page.waitForTimeout(1000);
    await page.evaluate((id) => {
      const timing = { up: 0, interactive: 0 };
      (window as any).__timing = timing;
      window.addEventListener("pointerup", () => (timing.up = performance.now()), { capture: true, once: true });
      new MutationObserver((_, observer) => {
        if (document.querySelector(`[data-screen-of="${id}"] iframe[data-screen-frame][data-interactive=true]`) === null) return;
        timing.interactive = performance.now();
        observer.disconnect();
      }).observe(document.body, { subtree: true, attributes: true, attributeFilter: ["data-interactive"] });
    }, id);
    await clickShape(page, id);
    await expect.poll(() => page.evaluate(() => (window as any).__timing.interactive), { timeout: 10_000 }).toBeGreaterThan(0);
    const { up, interactive } = await page.evaluate(() => (window as any).__timing);
    expect(interactive - up).toBeGreaterThanOrEqual(500);
    expect(interactive - up).toBeLessThan(900);
  });
});

test("a parked Screen's page stops drawing until it is picked again, and comes back where it left off instead of reloading", async ({ page }) => {
  await withRepository(page, {}, async (engine, project) => {
    const [first] = await screenShapes(engine, project);
    const second = { ...first, id: "shape:busy-second", index: "a2V", y: first.y + first.props.h + 200 };
    await putShapes(engine, project, [
      { ...first, props: { ...first.props, route: "/busy?n=0" } },
      { ...second, props: { ...first.props, route: "/busy?n=1" } },
    ]);
    await expect(page.locator("[data-testid=screen]")).toHaveCount(2);
    await page.mouse.click(60, 300);
    await page.keyboard.press("Shift+1");
    await page.waitForTimeout(800);
    const ticks = () => page.frames().find((frame) => frame.url().includes("/busy?n=0"))!.evaluate(() => Number(document.getElementById("tick")!.textContent));
    await clickShape(page, first.id);
    await expect(page.locator(`[data-shape-id="${first.id}"] [data-testid=screen]`)).toHaveAttribute("data-painted", "true", { timeout: 30_000 });
    await expect.poll(ticks).toBeGreaterThan(30);
    await clickShape(page, second.id);
    await expect(page.locator(`[data-screen-of="${first.id}"][data-parked=true]`)).toHaveCount(1, { timeout: 30_000 });
    const parkedAt = await ticks();
    await page.waitForTimeout(1000);
    expect(await ticks()).toBe(parkedAt);
    await clickShape(page, first.id);
    await expect.poll(ticks).toBeGreaterThan(parkedAt);
    expect(await ticks()).toBeLessThan(parkedAt + 600);
  });
});

test("the window in use sets the appearance Screens are pictured in: one opened later in another appearance does not keep it once the first is focused again", async ({ page, browser }) => {
  await withRepository(page, {}, async (engine) => {
    const appearance = async () => {
      const rpc = await engine.rpc();
      try {
        return (await rpc.call("preferences.get", { keys: ["screens.appearance"] })).values["screens.appearance"];
      } finally {
        await rpc.close();
      }
    };
    await page.emulateMedia({ colorScheme: "dark" });
    await expect.poll(appearance).toBe("dark");
    const other = await browser.newPage({ colorScheme: "light" });
    await other.goto(engine.origin);
    await expect(other.locator(".tl-canvas").first()).toBeVisible({ timeout: 20_000 });
    await expect.poll(appearance).toBe("light");
    await page.evaluate(() => window.dispatchEvent(new Event("focus")));
    await expect.poll(appearance).toBe("dark");
    await other.close();
  });
});

test("opening a Repository starts only its last used Instance, and resting the pointer on another Screen starts that one before any click", async ({ page }) => {
  await withRepository(page, { UNFRAMED_TEST_RENDERER: "ok" }, async (engine, project) => {
    const screen = page.locator("[data-testid=screen]");
    await expect(screen).toHaveAttribute("data-picture", /^[a-f0-9]{40}$/, { timeout: 30_000 });
    saveSetup(engine, project, {});
    const rpc = await engine.rpc();
    try {
      const state = async (id: string) => (await rpc.call("instances.status", { project, id })).state;
      const demanded = async () => (await rpc.call("instances.demand", { project, client: "probe", ids: [] })).instances.map((instance) => instance.id);
      const [first] = await screenShapes(engine, project);
      const used = first.props.instance as string;
      const other = await rpc.call("instances.create", { project, branch: "try/hover" });
      await expect.poll(() => state(other.id), { timeout: 30_000 }).toBe("stopped");
      await putShapes(engine, project, [{ ...first, id: "shape:second", x: first.x + first.props.w + 80, props: { ...first.props, instance: other.id, title: other.branch } }]);
      await rpc.call("instances.stop", { project, id: used });

      await page.addInitScript(() => {
        const seen: string[] = [];
        (window as unknown as { __overlays: string[] }).__overlays = seen;
        new MutationObserver(() => {
          for (const overlay of document.querySelectorAll("[data-testid=screen-overlay]")) seen.push(overlay.getAttribute("data-overlay") ?? "");
        }).observe(document, { subtree: true, childList: true });
      });
      await page.reload();
      await expect(screen).toHaveCount(2);
      await expect.poll(() => state(used), { timeout: 30_000 }).toBe("live");
      await page.waitForTimeout(1000);
      expect(await state(other.id)).toBe("stopped");
      expect(await demanded()).toEqual([]);

      const box = (await page.locator('[data-shape-id="shape:second"]').boundingBox())!;
      await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
      await expect.poll(() => state(other.id), { timeout: 30_000 }).toBe("live");
      expect(await demanded()).toEqual([]);
      await expect(page.locator("iframe[data-screen-frame]")).toHaveCount(0);
      expect(await page.evaluate(() => (window as unknown as { __overlays: string[] }).__overlays)).toEqual([]);

      await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
      await expect(page.locator('[data-shape-id="shape:second"] [data-testid=screen]')).toHaveAttribute("data-painted", "true", { timeout: 30_000 });
    } finally {
      await rpc.close();
    }
  });
});
