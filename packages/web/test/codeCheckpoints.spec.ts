import { execFileSync } from "node:child_process";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { Locator, Page } from "@playwright/test";
import { CODE_CHANGED } from "@unframed/domain";
import { createChat, engineChat, openChat, scriptFolder, sendThrough } from "./agent.ts";
import { expect, test } from "./fixtures.ts";
import { EDIT_SCRIPTS, screenShapes, withRepository } from "./screenHarness.ts";

const filesChecked = async (dialog: Locator) => {
  await expect(dialog.getByRole("heading")).toHaveText("Roll back the code?");
  await expect(dialog.locator("ul[aria-busy]")).toHaveCount(0, { timeout: 30_000 });
};

const holdFirstAnswer = async (page: Page, tag: string) => {
  let asked: string | undefined;
  const held: Array<() => void> = [];
  await page.routeWebSocket("**/ws", (socket) => {
    const server = socket.connectToServer();
    socket.onMessage((message) => {
      const frame = JSON.parse(String(message));
      if (asked === undefined && frame._tag === "Request" && frame.tag === tag) asked = frame.id;
      server.send(message);
    });
    server.onMessage((message) => {
      const frame = JSON.parse(String(message));
      if (asked !== undefined && frame._tag === "Exit" && frame.requestId === asked) held.push(() => socket.send(message));
      else socket.send(message);
    });
  });
  return {
    ready: () => held.length > 0,
    release: () => {
      for (const send of held.splice(0)) send();
    },
  };
};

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
    await filesChecked(dialog);
    await expect(dialog).toContainText("Restore the code to how it was before this turn. This changes these 2 files and drops any later edit to them:");
    await expect(dialog.getByRole("list", { name: "Files to roll back" }).getByRole("listitem")).toHaveText(["src/pages/index.html", "src/pages/pricing.html"]);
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
    await filesChecked(dialog);
    await expect(dialog.getByRole("list", { name: "Files to roll back" }).getByRole("listitem")).toHaveText(["src/pages/index.html", "src/pages/pricing.html"]);
    await expect(dialog).toContainText("Unframed leaves vendor/lib as it is, because it is a separate git repository.");
    await dialog.getByRole("button", { name: "Roll back" }).click();
    await expect(chat.getByTestId("recap-rolled-back")).toHaveText("Code rolled back");
    expect(await readFile(join(nested, "lib.js"), "utf8")).toBe("export {};\n");
  });
});

test("the roll back confirmation lists the files one per line in a list that scrolls, and wraps a long path only after a slash, not even at a hyphen, under a hanging indent", async ({ page }) => {
  const paths = [
    "src/features/billing/components/checkout/summary/LineItems.tsx",
    "packages/northwind-industries-holdings/apps/customer-portal/src/routes/settings/email-preferences/page.tsx",
    "src/features/billing/components/pricing/tiers/annual/Professional.tsx",
    "src/features/billing/components/pricing/tiers/monthly/Enterprise.tsx",
    "src/features/billing-and-invoicing/payment-method-picker/saved-cards/expired-card-banner.tsx",
    "src/lib/formatting/currency/locales/formatCurrencyForLocale.ts",
    "src/features/onboarding/steps/workspace/InviteTeammates.tsx",
    "src/features/onboarding/steps/workspace/NameWorkspace.tsx",
    "src/features/onboarding/steps/profile/UploadAvatarWithCropping.tsx",
    "src/App.tsx",
    "README.md",
  ];
  const scripts = await scriptFolder({ ...EDIT_SCRIPTS, deep: { when: "^Add the deep files", turns: [{ text: "Added them.", files: Object.fromEntries(paths.map((path) => [path, "export {};\n"])) }] } });
  await withRepository(page, { UNFRAMED_TEST_AGENT_SCRIPT: scripts }, async (engine, project) => {
    const [screen] = await screenShapes(engine, project);
    const chatId = await createChat(engine, { title: "Deep" }, project);
    await sendThrough(engine, chatId, "Add the deep files", [screen.id], project);
    await expect.poll(async () => (await engineChat(engine, chatId, project)).activities.some((activity) => activity.kind === CODE_CHANGED), { timeout: 30_000 }).toBe(true);

    const chat = await openChat(page, "Deep");
    await chat.getByTestId("recap-card").getByRole("button", { name: "Roll back code" }).click();
    const dialog = page.getByRole("alertdialog");
    await filesChecked(dialog);
    await expect(dialog).toContainText(`This changes these ${paths.length} files and drops any later edit to them:`);
    const list = dialog.getByRole("list", { name: "Files to roll back" });
    await expect(list.getByRole("listitem")).toHaveText([...paths].sort());
    const shown = await list.evaluate((element) => {
      const tops = (range: Range) => new Set([...range.getClientRects()].filter((rect) => rect.width > 0).map((rect) => Math.round(rect.top)));
      const split: string[] = [];
      const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT);
      for (let node = walker.nextNode(); node !== null; node = walker.nextNode()) {
        for (const match of (node.textContent ?? "").matchAll(/[^\s/]+\/?/g)) {
          const range = document.createRange();
          range.setStart(node, match.index);
          range.setEnd(node, match.index + match[0].length);
          if (tops(range).size > 1) split.push(match[0]);
        }
      }
      const lineStarts = (item: Element) => {
        const boxes = (item.children.length === 0 ? [item] : [...item.children]).map((part) => part.getBoundingClientRect()).sort((a, b) => a.top - b.top || a.left - b.left);
        const lines: Array<{ top: number; left: number }> = [];
        for (const box of boxes) {
          const line = lines.at(-1);
          if (line !== undefined && box.top < line.top + box.height / 2) line.left = Math.min(line.left, box.left);
          else lines.push({ top: box.top, left: box.left });
        }
        return lines.map((line) => Math.round(line.left));
      };
      const items = [...element.querySelectorAll("li")].map((item) => {
        const starts = lineStarts(item);
        return { lines: starts.length, left: Math.round(item.getBoundingClientRect().left), first: starts[0]!, later: starts.slice(1) };
      });
      const indent = Math.round(parseFloat(getComputedStyle(element.querySelector("li")!).paddingInlineStart));
      const dialogBox = element.closest("[role=alertdialog]")!.getBoundingClientRect();
      return {
        split,
        wrapped: items.filter((item) => item.lines > 1).length,
        lefts: new Set(items.map((item) => item.left)).size,
        firstLines: new Set(items.map((item) => item.first)).size,
        indent,
        laterOffsets: [...new Set(items.flatMap((item) => item.later.map((left) => left - item.first)))],
        scrolls: element.scrollHeight > element.clientHeight && getComputedStyle(element).overflowY === "auto",
        overflows: element.scrollWidth > element.clientWidth,
        focusable: element.tabIndex === 0,
        fits: dialogBox.bottom <= window.innerHeight && dialogBox.top >= 0,
      };
    });
    expect(shown.split).toEqual([]);
    expect(shown.wrapped).toBeGreaterThan(0);
    expect(shown.lefts).toBe(1);
    expect(shown.firstLines).toBe(1);
    expect(shown.indent).toBeGreaterThan(0);
    expect(shown.laterOffsets).toEqual([shown.indent]);
    expect(shown.scrolls).toBe(true);
    expect(shown.overflows).toBe(false);
    expect(shown.focusable).toBe(true);
    expect(shown.fits).toBe(true);
  });
});

test("the roll back confirmation opens at once and shows the files are being checked until the Instance answers", async ({ page }) => {
  const answer = await holdFirstAnswer(page, "instances.checkpointChanges");
  const scripts = await scriptFolder(EDIT_SCRIPTS);
  await withRepository(page, { UNFRAMED_TEST_AGENT_SCRIPT: scripts }, async (engine, project) => {
    const [screen] = await screenShapes(engine, project);
    const chatId = await createChat(engine, { title: "Heading" }, project);
    await sendThrough(engine, chatId, "Change the heading", [screen.id], project);
    await expect.poll(async () => (await engineChat(engine, chatId, project)).activities.some((activity) => activity.kind === CODE_CHANGED), { timeout: 30_000 }).toBe(true);

    const chat = await openChat(page, "Heading");
    await chat.getByTestId("recap-card").getByRole("button", { name: "Roll back code" }).click();
    const dialog = page.getByRole("alertdialog");
    await expect(dialog.getByRole("heading")).toHaveText("Roll back the code?");
    const list = dialog.getByRole("list", { name: "Files to roll back" });
    await expect(list).toHaveAttribute("aria-busy", "true");
    await expect(list.getByRole("listitem")).toHaveText(["Checking which files this turn changed…"]);
    await expect(dialog.getByRole("button", { name: "Roll back" })).toBeDisabled();
    await expect.poll(answer.ready, { timeout: 30_000 }).toBe(true);
    await expect(list.getByRole("listitem")).toHaveText(["Checking which files this turn changed…"]);
    answer.release();
    await expect(list.getByRole("listitem")).toHaveText(["src/pages/index.html", "src/pages/pricing.html"]);
    await expect(list).not.toHaveAttribute("aria-busy", "true");
    await expect(dialog.getByRole("button", { name: "Roll back" })).toBeEnabled();
  });
});

test("the roll back confirmation keeps its title in place when the file list arrives, and grows only downward", async ({ page }) => {
  const answer = await holdFirstAnswer(page, "instances.checkpointChanges");
  const paths = Array.from({ length: 11 }, (_, index) => `src/features/area-${index}/components/Panel.tsx`);
  const scripts = await scriptFolder({ ...EDIT_SCRIPTS, many: { when: "^Add the panels", turns: [{ text: "Added them.", files: Object.fromEntries(paths.map((path) => [path, "export {};\n"])) }] } });
  await withRepository(page, { UNFRAMED_TEST_AGENT_SCRIPT: scripts }, async (engine, project) => {
    const [screen] = await screenShapes(engine, project);
    const chatId = await createChat(engine, { title: "Panels" }, project);
    await sendThrough(engine, chatId, "Add the panels", [screen.id], project);
    await expect.poll(async () => (await engineChat(engine, chatId, project)).activities.some((activity) => activity.kind === CODE_CHANGED), { timeout: 30_000 }).toBe(true);

    const chat = await openChat(page, "Panels");
    await chat.getByTestId("recap-card").getByRole("button", { name: "Roll back code" }).click();
    const dialog = page.getByRole("alertdialog");
    const list = dialog.getByRole("list", { name: "Files to roll back" });
    await expect(list.getByRole("listitem")).toHaveText(["Checking which files this turn changed…"]);
    const box = () => dialog.evaluate((element) => {
      const title = element.querySelector("h2")!.getBoundingClientRect();
      const popup = element.getBoundingClientRect();
      return { title: Math.round(title.top), top: Math.round(popup.top), bottom: Math.round(popup.bottom) };
    });
    await expect.poll(async () => (await dialog.getAttribute("data-open")) !== null && !(await dialog.evaluate((element) => element.hasAttribute("data-starting-style") || element.getAnimations().some((animation) => animation.playState === "running")))).toBe(true);
    const checking = await box();
    await expect.poll(answer.ready, { timeout: 30_000 }).toBe(true);
    answer.release();
    await expect(list.getByRole("listitem")).toHaveCount(paths.length);
    const listed = await box();
    expect(listed.bottom - checking.bottom).toBeGreaterThan(40);
    expect(listed.title).toBe(checking.title);
    expect(listed.top).toBe(checking.top);
  });
});

test("the roll back confirmation shows why it cannot check the code, inside the dialog, and offers no roll back", async ({ page }) => {
  await page.routeWebSocket("**/ws", (socket) => {
    const server = socket.connectToServer();
    socket.onMessage((message) => {
      const frame = JSON.parse(String(message));
      if (frame._tag === "Request" && frame.tag === "instances.checkpointChanges") server.send(JSON.stringify({ ...frame, payload: { ...frame.payload, id: "missing-instance" } }));
      else server.send(message);
    });
    server.onMessage((message) => socket.send(message));
  });
  const scripts = await scriptFolder(EDIT_SCRIPTS);
  await withRepository(page, { UNFRAMED_TEST_AGENT_SCRIPT: scripts }, async (engine, project) => {
    const [screen] = await screenShapes(engine, project);
    const chatId = await createChat(engine, { title: "Heading" }, project);
    await sendThrough(engine, chatId, "Change the heading", [screen.id], project);
    await expect.poll(async () => (await engineChat(engine, chatId, project)).activities.some((activity) => activity.kind === CODE_CHANGED), { timeout: 30_000 }).toBe(true);

    const chat = await openChat(page, "Heading");
    await chat.getByTestId("recap-card").getByRole("button", { name: "Roll back code" }).click();
    const dialog = page.getByRole("alertdialog");
    await expect(dialog.getByRole("heading")).toHaveText("Could not check the code");
    await expect(dialog).toContainText("Unframed could not read what this turn changed, so nothing was rolled back.");
    await expect(dialog).toContainText("That worktree does not exist.");
    await expect(dialog.getByRole("button", { name: "Roll back" })).toHaveCount(0);
    await expect(dialog.getByRole("list")).toHaveCount(0);
    await dialog.getByRole("button", { name: "Close" }).click();
    await expect(dialog).toHaveCount(0);
  });
});

test("the recap card cuts a long path by whole folders behind an ellipsis that starts at the same x on every row", async ({ page }) => {
  const long = "src/features/billing/SubscriptionCheckoutSummaryWithAnnualAndMonthlyTiersAndTrialPeriodAndCouponsAndTaxes.tsx";
  const paths = [
    long,
    "src/features/billing/components/pricing/tiers/annual/Basic.tsx",
    "src/features/billing/components/pricing/tiers/annual/Professional.tsx",
    "src/features/billing/components/pricing/tiers/monthly/Enterprise.tsx",
    "src/features/billing/components/pricing/tiers/monthly/Team.tsx",
    "src/features/billing/components/checkout/summary/LineItems.tsx",
    "src/features/billing/components/checkout/summary/Totals.tsx",
    "src/features/billing/hooks/useSubscriptionWithTrialPeriod.ts",
    "src/features/onboarding/steps/workspace/InviteTeammates.tsx",
    "src/features/onboarding/steps/workspace/NameWorkspace.tsx",
    "src/features/onboarding/steps/profile/UploadAvatarWithCropping.tsx",
    "src/lib/formatting/currency/locales/formatCurrencyForLocale.ts",
    "src/App.tsx",
    "README.md",
  ];
  const scripts = await scriptFolder({ ...EDIT_SCRIPTS, tiers: { when: "^Add the pricing tiers", turns: [{ text: "Added the tiers.", files: Object.fromEntries(paths.map((path) => [path, "export {};\n"])) }] } });
  await withRepository(page, { UNFRAMED_TEST_AGENT_SCRIPT: scripts }, async (engine, project) => {
    const [screen] = await screenShapes(engine, project);
    const chatId = await createChat(engine, { title: "Tiers" }, project);
    await sendThrough(engine, chatId, "Add the pricing tiers", [screen.id], project);
    await expect.poll(async () => (await engineChat(engine, chatId, project)).activities.some((activity) => activity.kind === CODE_CHANGED), { timeout: 30_000 }).toBe(true);

    const chat = await openChat(page, "Tiers");
    const rows = chat.getByTestId("recap-card").getByTestId("recap-code-row");
    await expect(rows).toHaveCount(paths.length);
    const shown = await rows.evaluateAll((items) =>
      items.map((row) => {
        const path = row.querySelector<HTMLElement>("[title]")!;
        const part = (id: string) => row.querySelector<HTMLElement>(`[data-testid=${id}]`);
        const ellipsis = part("recap-code-ellipsis");
        const parts = ["recap-code-folder", "recap-code-name"].map(part).filter((element) => element !== null);
        return {
          title: path.title,
          hidden: part("recap-code-hidden")?.textContent ?? "",
          visible: `${ellipsis?.textContent ?? ""}${parts.map((element) => element.textContent).join("")}`,
          ellipsisAt: ellipsis === null ? undefined : ellipsis.getBoundingClientRect().left - path.getBoundingClientRect().left,
          clipped: parts.some((element) => element.scrollWidth > element.clientWidth),
          overflows: [ellipsis, ...parts].some((element) => element !== null && element.getBoundingClientRect().right > path.getBoundingClientRect().right + 0.5),
        };
      }),
    );
    expect(shown.map((row) => row.title)).toEqual([...paths].sort());
    const cut = shown.filter((row) => row.ellipsisAt !== undefined);
    expect(cut.length).toBeGreaterThan(1);
    expect(shown.some((row) => row.ellipsisAt === undefined && row.title.includes("/"))).toBe(true);
    for (const row of shown) {
      expect(row.clipped).toBe(row.title === long);
      expect(row.overflows).toBe(false);
      if (row.ellipsisAt === undefined) expect(row.visible).toBe(row.title);
      else {
        expect(row.ellipsisAt).toBe(0);
        expect(row.hidden.endsWith("/")).toBe(true);
        expect(`${row.hidden}${row.visible.slice("…/".length)}`).toBe(row.title);
        expect(row.visible.startsWith("…/")).toBe(true);
      }
    }
  });
});
