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

test("the roll back confirmation wraps a long path only after a slash, so no folder or file name splits across lines, not even at a hyphen", async ({ page }) => {
  const paths = [
    "src/features/billing/components/checkout/summary/LineItems.tsx",
    "packages/northwind-industries-holdings/apps/customer-portal/src/routes/settings/email-preferences/page.tsx",
    "src/features/billing/components/pricing/tiers/annual/Professional.tsx",
    "src/features/billing/components/pricing/tiers/monthly/Enterprise.tsx",
    "src/features/billing-and-invoicing/payment-method-picker/saved-cards/expired-card-banner.tsx",
    "src/lib/formatting/currency/locales/formatCurrencyForLocale.ts",
  ];
  const scripts = await scriptFolder({ ...EDIT_SCRIPTS, deep: { when: "^Add the deep files", turns: [{ text: "Added them.", files: Object.fromEntries(paths.map((path) => [path, "export {};\n"])) }] } });
  await withRepository(page, { UNFRAMED_TEST_AGENT_SCRIPT: scripts }, async (engine, project) => {
    const [screen] = await screenShapes(engine, project);
    const chatId = await createChat(engine, { title: "Deep" }, project);
    await sendThrough(engine, chatId, "Add the deep files", [screen.id], project);
    await expect.poll(async () => (await engineChat(engine, chatId, project)).activities.some((activity) => activity.kind === CODE_CHANGED), { timeout: 30_000 }).toBe(true);

    const chat = await openChat(page, "Deep");
    await chat.getByTestId("recap-card").getByRole("button", { name: "Roll back code" }).click();
    const description = page.getByRole("alertdialog").locator("[data-slot=alert-dialog-description]");
    for (const path of paths) await expect(description).toContainText(path);
    const wrapped = await description.evaluate((element) => {
      const tops = (range: Range) => new Set([...range.getClientRects()].filter((rect) => rect.width > 0).map((rect) => Math.round(rect.top)));
      const whole = document.createRange();
      whole.selectNodeContents(element);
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
      return { lines: tops(whole).size, split, overflows: element.scrollWidth > element.clientWidth };
    });
    expect(wrapped.lines).toBeGreaterThan(3);
    expect(wrapped.split).toEqual([]);
    expect(wrapped.overflows).toBe(false);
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
