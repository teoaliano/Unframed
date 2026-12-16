import { readFile } from "node:fs/promises";
import type { Locator } from "@playwright/test";
import { join } from "node:path";
import { openCanvas } from "./canvas.ts";
import { putRecords } from "./media.ts";
import { artifactColumn, expect, FIXTURES, openNewChat, say, scriptFolder, startAgentEngine } from "./agent.ts";
import { test } from "./fixtures.ts";

// Copy code and Copy as Markdown write the system clipboard: this runs in the clipboard project (playwright.config.ts).
test.use({ permissions: ["clipboard-read", "clipboard-write"] });

const lineBreaks = (code: Locator): Promise<string[]> =>
  code.evaluate((element) => {
    const range = document.createRange();
    const breaks: string[] = [];
    let top: number | undefined;
    let before = "";
    for (const text of [...element.childNodes].filter((node): node is Text => node.nodeType === Node.TEXT_NODE)) {
      for (let at = 0; at < text.length; at++) {
        range.setStart(text, at);
        range.setEnd(text, at + 1);
        const rect = range.getClientRects()[0];
        if (rect === undefined) continue;
        if (top !== undefined && rect.top > top + 1) breaks.push(before + text.data[at]);
        top = rect.top;
        before = text.data[at]!;
      }
    }
    return breaks;
  });

test("a reply renders as markdown: headings, a table to copy, a task list, a code block to copy, a quote and a link to a new tab", async ({ page }) => {
  const markdown = JSON.parse(await readFile(join(FIXTURES, "markdown.json"), "utf8"));
  const agent = await startAgentEngine({ script: await scriptFolder({ markdown }) });
  try {
    await openCanvas(page, agent);
    await putRecords(agent, artifactColumn([{ id: "shape:m1", kind: "motion", title: "Intro" }, { id: "shape:m2", kind: "motion", title: "Outro" }]));
    const panel = await openNewChat(page);
    await say(panel, "show me the markdown formatting");
    const reply = panel.locator("[data-role='assistant'] .chat-markdown");
    await expect(reply.getByRole("heading", { level: 2 })).toHaveText("What I changed");
    await expect(reply.getByRole("heading", { level: 3 })).toHaveText("The two motions");

    const table = reply.getByRole("table");
    await expect(table.getByRole("columnheader")).toHaveText(["Shape", "Title", "Duration"]);
    await reply.getByRole("button", { name: "Table actions" }).click();
    await page.getByRole("menuitem", { name: "Copy as Markdown" }).click();
    await expect
      .poll(() => page.evaluate(() => navigator.clipboard.readText()))
      .toBe("| Shape | Title | Duration |\n| --- | --- | --- |\n| m1 | Intro (red) | 2s |\n| m2 | Outro (red) | 2s |");
    await reply.getByRole("button", { name: "Table actions" }).click();
    await expect(page.getByRole("menuitem", { name: "Copy as CSV" })).toBeVisible();
    await page.keyboard.press("Escape");

    const tasks = reply.getByRole("checkbox");
    await expect(tasks).toHaveCount(2);
    await expect(tasks.first()).toBeChecked();
    await expect(tasks.nth(1)).not.toBeChecked();
    await expect(reply.locator("ol > li")).toHaveCount(3);

    const code = reply.getByTestId("code-block");
    await expect(code).toHaveAttribute("data-language", "json");
    await expect(code.getByText("json", { exact: true })).toBeVisible();
    await code.getByRole("button", { name: "Copy code" }).click();
    await expect(code.getByRole("button", { name: "Copied" })).toBeVisible();
    expect(await page.evaluate(() => navigator.clipboard.readText())).toContain('"type": "update", "id": "m1"');
    await expect(code.getByRole("button", { name: "Copy code" })).toBeVisible({ timeout: 3000 });
    await code.getByRole("button", { name: "Wrap lines" }).click();
    await expect(code.getByRole("button", { name: "Disable line wrap" })).toBeVisible();

    await expect(reply.locator("blockquote")).toContainText("The titles are shape labels, not text inside the compositions.");
    const link = reply.getByRole("link", { name: "HyperFrames contract" });
    await expect(link).toHaveAttribute("href", "https://example.com/contract");
    await expect(link).toHaveAttribute("target", "_blank");
    await expect(link).toHaveAttribute("rel", "noopener noreferrer");
  } finally {
    await agent.dispose();
  }
});

test("HTML in a reply shows as text and never runs; the person's own **text** stays literal", async ({ page }) => {
  const agent = await startAgentEngine({
    script: await scriptFolder({
      html: { when: "^html", turns: [{ text: 'Inline <b>bold</b> and <img src="x" onerror="window.__ran = true">.\n\n<script>window.__ran = true</script>\n\n[a trap](javascript:window.__ran=true)' }] },
    }),
  });
  try {
    await openCanvas(page, agent);
    const panel = await openNewChat(page);
    await say(panel, "html **not bold** # nor a heading");
    await expect(panel.locator("[data-role='user'] [data-testid='message-text']")).toHaveText("html **not bold** # nor a heading");
    await expect(panel.locator("[data-role='user'] strong")).toHaveCount(0);
    const reply = panel.locator("[data-role='assistant'] .chat-markdown");
    await expect(reply).toContainText("Inline <b>bold</b> and <img src=\"x\" onerror=\"window.__ran = true\">.");
    await expect(reply).toContainText("<script>window.__ran = true</script>");
    await expect(reply.locator("b, img, script")).toHaveCount(0);
    await expect(reply.getByRole("link", { name: "a trap" })).toHaveCount(0);
    expect(await page.evaluate(() => (window as unknown as { __ran?: boolean }).__ran)).toBeUndefined();
  } finally {
    await agent.dispose();
  }
});

test("long inline code in a reply wraps only after a slash, a dash or an underscore, or before a capital, and every line of it keeps its chip", async ({ page }) => {
  const path = "/Users/someone/Projects/unframed-workspace/packages/engine/src/repositories/analysis-tools/placement/after-setup/sections/every-route/analysisTools.ts";
  const url = "postgres://localhost:5432/unframed-development-database/with-a-much-longer-name-than-fits/and-a-schema-name/and-a-table-name-that-goes-on-and-on";
  const agent = await startAgentEngine({ script: await scriptFolder({ code: { when: "^where", turns: [{ text: `The file is \`${path}\` and the database is \`${url}\`.` }] } }) });
  try {
    await openCanvas(page, agent);
    const panel = await openNewChat(page);
    await say(panel, "where is it");
    const codes = panel.locator("[data-role='assistant'] .chat-markdown code");
    await expect(codes).toHaveText([path, url]);
    for (const code of await codes.all()) {
      const breaks = await lineBreaks(code);
      const decoration = await code.evaluate((element) => {
        const style = getComputedStyle(element) as CSSStyleDeclaration & { webkitBoxDecorationBreak?: string };
        return style.boxDecorationBreak || style.webkitBoxDecorationBreak;
      });
      expect(breaks.length).toBeGreaterThan(0);
      for (const pair of breaks) expect(pair, `broke between "${pair}"`).toMatch(/^[/_-]|^[a-z][A-Z]$/);
      expect(decoration).toBe("clone");
    }
  } finally {
    await agent.dispose();
  }
});

test("inline code never offers a break right after its leading slashes, dashes or underscores, so a short route or flag stays whole", async ({ page }) => {
  const chips = ["/api", "__dirname", "--experimental-https", "pnpm dev -- --port 3000", "/[team]/settings/", "postgres://localhost:5432/team-board"];
  const agent = await startAgentEngine({ script: await scriptFolder({ code: { when: "^which", turns: [{ text: chips.map((chip) => `\`${chip}\``).join(" and ") }] } }) });
  try {
    await openCanvas(page, agent);
    const panel = await openNewChat(page);
    await say(panel, "which routes");
    const codes = panel.locator("[data-role='assistant'] .chat-markdown code");
    await expect(codes).toHaveText(chips);
    const breaks = await codes.evaluateAll((elements) => elements.map((element) => [...element.childNodes].map((node) => (node.nodeName === "WBR" ? "|" : node.textContent)).join("")));
    expect(breaks).toEqual(["/api", "__dirname", "--experimental-|https", "pnpm dev -- --port 3000", "/[team]/|settings/", "postgres://|localhost:5432/|team-|board"]);
  } finally {
    await agent.dispose();
  }
});

test("inline code never breaks after a leading single lowercase letter, so eBay, iPhone and iOS stay whole", async ({ page }) => {
  const chips = ["eBay", "iPhone", "iOS", "/iPhone", "settings.iCloudSync", "macOS", "getElementsByClassName"];
  const agent = await startAgentEngine({ script: await scriptFolder({ code: { when: "^brands", turns: [{ text: chips.map((chip) => `\`${chip}\``).join(" and ") }] } }) });
  try {
    await openCanvas(page, agent);
    const panel = await openNewChat(page);
    await say(panel, "brands please");
    const codes = panel.locator("[data-role='assistant'] .chat-markdown code");
    await expect(codes).toHaveText(chips);
    const breaks = await codes.evaluateAll((elements) => elements.map((element) => [...element.childNodes].map((node) => (node.nodeName === "WBR" ? "|" : node.textContent)).join("")));
    expect(breaks).toEqual(["eBay", "iPhone", "iOS", "/iPhone", "settings.iCloud|Sync", "mac|OS", "get|Elements|By|Class|Name"]);
  } finally {
    await agent.dispose();
  }
});

test("long env names and camelCase identifiers in inline code wrap after an underscore or before a capital, never mid-word", async ({ page }) => {
  const env = "NEXT_PUBLIC_SUPABASE_ANON_KEY_FOR_LOCAL_DEVELOPMENT_ONLY_WITH_A_MUCH_LONGER_NAME_THAN_FITS_IN_THE_PANEL";
  const hook = "useRepositorySetupAnalysisWithEveryRouteAndEverySectionPlacedAfterTheFirstScreenLoadsCompletely";
  const agent = await startAgentEngine({ script: await scriptFolder({ code: { when: "^names", turns: [{ text: `Set \`${env}\` and call \`${hook}\`.` }] } }) });
  try {
    await openCanvas(page, agent);
    const panel = await openNewChat(page);
    await say(panel, "names please");
    const codes = panel.locator("[data-role='assistant'] .chat-markdown code");
    await expect(codes).toHaveText([env, hook]);
    const [envBreaks, hookBreaks] = await Promise.all((await codes.all()).map(lineBreaks));
    expect(envBreaks!.length).toBeGreaterThan(0);
    for (const pair of envBreaks!) expect(pair[0], `broke between "${pair}"`).toBe("_");
    expect(hookBreaks!.length).toBeGreaterThan(0);
    for (const pair of hookBreaks!) expect(pair, `broke between "${pair}"`).toMatch(/^[a-z][A-Z]$/);
    const breaks = await codes.evaluateAll((elements) => elements.map((element) => [...element.childNodes].map((node) => (node.nodeName === "WBR" ? "|" : node.textContent)).join("")));
    expect(breaks[0]).toBe(env.replaceAll("_", "_|"));
    expect(breaks[1]).toBe(hook.replace(/([a-z])(?=[A-Z])/g, "$1|"));
  } finally {
    await agent.dispose();
  }
});

test("a wrapped inline code chip never reaches past the reply's text column", async ({ page }) => {
  const path = "packages/engine/src/repositories/analysis-tools/placement/after-setup/sections/every-route/analysisTools.ts";
  const lines = Array.from({ length: 24 }, (_, at) => `${"Step ".repeat(at % 8)}${"x".repeat(Math.floor(at / 8) * 3)} \`${path}\``);
  const agent = await startAgentEngine({ script: await scriptFolder({ code: { when: "^chips", turns: [{ text: lines.join("\n\n") }] } }) });
  try {
    await openCanvas(page, agent);
    const panel = await openNewChat(page);
    await say(panel, "chips please");
    const reply = panel.locator("[data-role='assistant'] .chat-markdown");
    await expect(reply.locator("code")).toHaveCount(lines.length);
    const { overhang, lineEnds } = await reply.evaluate((element) => {
      const column = element.getBoundingClientRect().right;
      let overhang = 0;
      let lineEnds = 0;
      for (const code of element.querySelectorAll(":not(pre) > code")) {
        const rects = [...code.getClientRects()];
        lineEnds += rects.length - 1;
        for (const rect of rects) overhang = Math.max(overhang, rect.right - column);
      }
      return { overhang, lineEnds };
    });
    expect(lineEnds).toBeGreaterThan(0);
    expect(overhang).toBeLessThanOrEqual(0.5);
  } finally {
    await agent.dispose();
  }
});

test("a code block and a table end at the same edge whether or not their reply holds inline code", async ({ page }) => {
  const blocks = "```sh\npnpm --filter @unframed/web exec playwright test packages/web/test/agentMarkdown.spec.ts --project=clipboard\n```\n\n| Step | Result |\n| --- | --- |\n| Install | Done |";
  const agent = await startAgentEngine({
    script: await scriptFolder({ code: { when: "^pair", turns: [{ text: `No inline code here.\n\n${blocks}` }, { text: `This reply holds \`one\` chip.\n\n${blocks}` }] } }),
  });
  try {
    await openCanvas(page, agent);
    const panel = await openNewChat(page);
    const replies = panel.locator("[data-role='assistant'] .chat-markdown");
    await say(panel, "pair please");
    await expect(replies).toHaveCount(1);
    await say(panel, "pair again");
    await expect(replies).toHaveCount(2);
    await expect(replies.nth(1).locator("code").first()).toHaveText("one");
    const edges = await replies.evaluateAll((elements) =>
      elements.map((element) => [...element.querySelectorAll("[data-testid='code-block'], .chat-markdown-table-container")].map((block) => block.getBoundingClientRect().right)),
    );
    expect(edges[0]).toHaveLength(2);
    expect(edges[1]).toEqual(edges[0]);
  } finally {
    await agent.dispose();
  }
});

test("a runaway line of dashes, slashes or underscores in inline code renders at once", async ({ page }) => {
  const dashes = "-".repeat(200_000);
  const slashes = `a${"/".repeat(200_000)}b`;
  const underscores = `a${"_".repeat(200_000)}`;
  const agent = await startAgentEngine({ script: await scriptFolder({ code: { when: "^runaway", turns: [{ text: `\`${dashes}\` then \`${slashes}\` then \`${underscores}\`` }] } }) });
  try {
    await openCanvas(page, agent);
    const panel = await openNewChat(page);
    await say(panel, "runaway output");
    await expect(panel.locator("[data-role='assistant'] .chat-markdown code")).toHaveText([dashes, slashes, underscores], { timeout: 10_000 });
  } finally {
    await agent.dispose();
  }
});
