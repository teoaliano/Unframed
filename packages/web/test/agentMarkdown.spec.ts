import { readFile } from "node:fs/promises";
import { join } from "node:path";
import type { Locator } from "@playwright/test";
import { openCanvas } from "./canvas.ts";
import { putRecords } from "./media.ts";
import { artifactColumn, expect, FIXTURES, openNewChat, say, scriptFolder, startAgentEngine } from "./agent.ts";
import { test } from "./fixtures.ts";
import { expectToken, inBothSchemes, styleOf, tokenColor } from "./kit.ts";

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

const lineStarts = (reply: Locator): Promise<number[][]> =>
  reply.evaluate((element) =>
    [...element.querySelectorAll("p")].map((paragraph) => {
      const range = document.createRange();
      const walker = document.createTreeWalker(paragraph, NodeFilter.SHOW_TEXT);
      const starts: number[] = [];
      let top: number | undefined;
      let offset = 0;
      for (let node = walker.nextNode() as Text | null; node !== null; node = walker.nextNode() as Text | null) {
        for (let at = 0; at < node.length; at++, offset++) {
          range.setStart(node, at);
          range.setEnd(node, at + 1);
          const rect = range.getClientRects()[0];
          if (rect === undefined) continue;
          if (top !== undefined && rect.top > top + 1) starts.push(offset);
          top = rect.top;
        }
      }
      return starts;
    }),
  );

const breakMarks = (codes: Locator): Promise<string[]> =>
  codes.evaluateAll((elements) => elements.map((element) => [...element.childNodes].map((node) => (node.nodeName === "WBR" ? "|" : node.textContent)).join("")));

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

test("the text of a task item starts at the same edge as the text of the bulleted and numbered items beside it", async ({ page }) => {
  const text = "- A bulleted item\n- [x] A done task\n- [ ] An open task\n- Another bulleted item\n\n1. A numbered item\n2. Another numbered item";
  const agent = await startAgentEngine({ script: await scriptFolder({ tasks: { when: "^tasks", turns: [{ text }] } }) });
  try {
    await openCanvas(page, agent);
    const panel = await openNewChat(page);
    await say(panel, "tasks please");
    const reply = panel.locator("[data-role='assistant'] .chat-markdown");
    await expect(reply.getByRole("checkbox")).toHaveCount(2);
    const starts = await reply.evaluate((element) =>
      [...element.querySelectorAll("li")].map((item) => {
        const walker = document.createTreeWalker(item, NodeFilter.SHOW_TEXT, (node) => (node.textContent?.trim() ? NodeFilter.FILTER_ACCEPT : NodeFilter.FILTER_SKIP));
        const text = walker.nextNode() as Text;
        const first = text.data.search(/\S/);
        const range = document.createRange();
        range.setStart(text, first);
        range.setEnd(text, first + 1);
        return { task: item.classList.contains("task-list-item"), left: range.getClientRects()[0]!.left };
      }),
    );
    expect(starts.filter((start) => start.task)).toHaveLength(2);
    for (const start of starts) expect(Math.abs(start.left - starts[0]!.left), JSON.stringify(starts)).toBeLessThanOrEqual(0.5);
  } finally {
    await agent.dispose();
  }
});

test("a task checkbox paints its box and its check mark with the reply's own task checkbox colours, in light and in dark", async ({ page }) => {
  const agent = await startAgentEngine({ script: await scriptFolder({ tasks: { when: "^tasks", turns: [{ text: "- [x] A done task\n- [ ] An open task" }] } }) });
  try {
    await openCanvas(page, agent);
    const panel = await openNewChat(page);
    await say(panel, "tasks please");
    const reply = panel.locator("[data-role='assistant'] .chat-markdown");
    const [done, open] = [reply.getByRole("checkbox").first(), reply.getByRole("checkbox").nth(1)];
    await expect(done).toBeChecked();
    await expect(open).not.toBeChecked();
    await inBothSchemes(page, async () => {
      for (const box of [done, open]) {
        expect(await styleOf(box, "appearance")).toBe("none");
        expect(await box.evaluate((element) => [element.getBoundingClientRect().width, element.getBoundingClientRect().height])).toEqual([12, 12]);
      }
      await expectToken(open, "border-top-color", "--chat-markdown-task-checkbox-border");
      await expectToken(open, "background-color", "--chat-markdown-task-checkbox-surface");
      await expectToken(done, "border-top-color", "--chat-markdown-checked-task-checkbox-surface");
      await expectToken(done, "background-color", "--chat-markdown-checked-task-checkbox-surface");
      const mark = (box: Locator) => box.evaluate((element) => ({ content: getComputedStyle(element, "::before").content, color: getComputedStyle(element, "::before").backgroundColor }));
      expect((await mark(open)).content).toBe("none");
      expect((await mark(done)).content).not.toBe("none");
      expect((await mark(done)).color).toBe(await tokenColor(page, "--chat-markdown-checked-task-checkbox-check"));
    });
  } finally {
    await agent.dispose();
  }
});

const numbers = (list: Locator) =>
  list.evaluate((element) =>
    [...element.children].map((item) => {
      const marker = getComputedStyle(item, "::before");
      const left = item.getBoundingClientRect().left + Number.parseFloat(marker.left);
      const walker = document.createTreeWalker(item, NodeFilter.SHOW_TEXT, (node) => (node.textContent?.trim() ? NodeFilter.FILTER_ACCEPT : NodeFilter.FILTER_SKIP));
      const text = walker.nextNode() as Text;
      const range = document.createRange();
      range.setStart(text, text.data.search(/\S/));
      range.setEnd(text, text.data.search(/\S/) + 1);
      return {
        content: marker.content,
        left,
        right: left + Number.parseFloat(marker.width),
        text: range.getClientRects()[0]!.left,
        checkbox: item.querySelector(":scope > input")?.getBoundingClientRect().left,
        column: element.closest(".chat-markdown")!.getBoundingClientRect().left,
        edge: element.getBoundingClientRect().left,
      };
    }),
  );

const expectOneNumberColumn = (boxes: Awaited<ReturnType<typeof numbers>>) => {
  for (const box of boxes) {
    expect(box.content, JSON.stringify(boxes)).toContain("counter(list-item");
    expect(box.left, JSON.stringify(boxes)).toBeGreaterThanOrEqual(box.column - 0.5);
    expect(box.left, JSON.stringify(boxes)).toBeGreaterThanOrEqual(box.edge - 0.5);
    expect(box.text - box.right, JSON.stringify(boxes)).toBeGreaterThanOrEqual(2);
    expect(Math.abs(box.right - boxes[0]!.right), JSON.stringify(boxes)).toBeLessThanOrEqual(0.5);
    expect(Math.abs(box.text - boxes[0]!.text), JSON.stringify(boxes)).toBeLessThanOrEqual(0.5);
  }
};

test("a numbered reply that runs past nine steps keeps every number, two digits or three, inside the reply's text column", async ({ page }) => {
  const twelve = Array.from({ length: 12 }, (_, at) => `${at + 1}. Step ${at + 1}`).join("\n");
  const late = ["98. Step 98", "99. Step 99", "100. Step 100"].join("\n");
  const agent = await startAgentEngine({ script: await scriptFolder({ steps: { when: "^steps", turns: [{ text: `${twelve}\n\nThen:\n\n${late}` }] } }) });
  try {
    await openCanvas(page, agent);
    const panel = await openNewChat(page);
    await say(panel, "steps please");
    const lists = panel.locator("[data-role='assistant'] .chat-markdown ol");
    await expect(lists).toHaveCount(2);
    for (const list of await lists.all()) expectOneNumberColumn(await numbers(list));
  } finally {
    await agent.dispose();
  }
});

test("a numbered reply whose numbers run to five digits or more keeps every number inside the reply's text column", async ({ page }) => {
  const steps = (from: number) => Array.from({ length: 3 }, (_, at) => `${from + at}. Step ${from + at}`).join("\n");
  const agent = await startAgentEngine({ script: await scriptFolder({ steps: { when: "^steps", turns: [{ text: `${steps(12345)}\n\nThen:\n\n${steps(123456789)}` }] } }) });
  try {
    await openCanvas(page, agent);
    const panel = await openNewChat(page);
    await say(panel, "steps please");
    const lists = panel.locator("[data-role='assistant'] .chat-markdown ol");
    await expect(lists).toHaveCount(2);
    for (const list of await lists.all()) expectOneNumberColumn(await numbers(list));
  } finally {
    await agent.dispose();
  }
});

test("a lettered sub-list and a Roman-numeral sub-sub-list keep their widest letters inside their own gutter", async ({ page }) => {
  const letters = Array.from({ length: 13 }, (_, at) => `   ${at + 1}. Sub-step ${at + 1}`);
  const numerals = Array.from({ length: 8 }, (_, at) => `       ${at + 1}. Detail ${at + 1}`);
  const text = ["1. Step one", ...letters, ...numerals, "2. Step two"].join("\n");
  const agent = await startAgentEngine({ script: await scriptFolder({ nested: { when: "^nested", turns: [{ text }] } }) });
  try {
    await openCanvas(page, agent);
    const panel = await openNewChat(page);
    await say(panel, "nested please");
    const reply = panel.locator("[data-role='assistant'] .chat-markdown");
    await expect(reply.locator("ol ol ol > li")).toHaveCount(8);
    const lettered = await numbers(reply.locator("ol ol").first());
    const roman = await numbers(reply.locator("ol ol ol"));
    expect(lettered.map((box) => box.content)).toContain('counter(list-item, lower-alpha) "."');
    expect(roman.map((box) => box.content)).toContain('counter(list-item, lower-roman) "."');
    expectOneNumberColumn(lettered);
    expectOneNumberColumn(roman);
  } finally {
    await agent.dispose();
  }
});

test("a numbered plan written as tasks shows each step number before its checkbox, and plain steps in the same list line up with them", async ({ page }) => {
  const text = "1. [x] A done step\n2. [ ] An open step\n3. A plain step\n\n- [ ] A bulleted task\n- A bulleted item";
  const agent = await startAgentEngine({ script: await scriptFolder({ plan: { when: "^plan", turns: [{ text }] } }) });
  try {
    await openCanvas(page, agent);
    const panel = await openNewChat(page);
    await say(panel, "plan please");
    const reply = panel.locator("[data-role='assistant'] .chat-markdown");
    await expect(reply.getByRole("checkbox")).toHaveCount(3);
    const steps = await numbers(reply.locator("ol"));
    expect(steps).toHaveLength(3);
    expectOneNumberColumn(steps);
    for (const step of steps.slice(0, 2)) {
      expect(step.checkbox! - step.right, JSON.stringify(steps)).toBeGreaterThanOrEqual(2);
      expect(step.text - step.checkbox!, JSON.stringify(steps)).toBeGreaterThan(12);
    }
    expect(steps[2]!.checkbox).toBeUndefined();
    const bulleted = reply.locator("ul > li.task-list-item");
    expect(await styleOf(bulleted, "list-style-type")).toBe("none");
    expect(await bulleted.evaluate((element) => getComputedStyle(element, "::before").content)).toBe("none");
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
    const breaks = await breakMarks(codes);
    expect(breaks).toEqual(["/api", "__dirname", "--experimental-|https", "pnpm dev -- --port 3000", "/[team]/|settings/", "postgres://|localhost:5432/|team-|board"]);
  } finally {
    await agent.dispose();
  }
});

test("inline code never breaks after a leading single lowercase letter or inside a camelCase word of 20 characters or fewer, so eBay, iOS, macOS and useState stay whole", async ({ page }) => {
  const chips = ["eBay", "iPhone", "iOS", "/iPhone", "settings.iCloudSync", "macOS", "useState", "useImperativeHandle", "getElementsByClassName", "app.getServerSidePropsForEveryRoute"];
  const agent = await startAgentEngine({ script: await scriptFolder({ code: { when: "^brands", turns: [{ text: chips.map((chip) => `\`${chip}\``).join(" and ") }] } }) });
  try {
    await openCanvas(page, agent);
    const panel = await openNewChat(page);
    await say(panel, "brands please");
    const codes = panel.locator("[data-role='assistant'] .chat-markdown code");
    await expect(codes).toHaveText(chips);
    const breaks = await breakMarks(codes);
    expect(breaks).toEqual(["eBay", "iPhone", "iOS", "/iPhone", "settings.iCloudSync", "macOS", "useState", "useImperativeHandle", "get|Elements|By|Class|Name", "app.get|Server|Side|Props|For|Every|Route"]);
  } finally {
    await agent.dispose();
  }
});

test("a dotted chain of short camelCase names in inline code wraps only before a capital, never mid-word", async ({ page }) => {
  const chain = "self.navigationController.topViewController.presentedViewController";
  const agent = await startAgentEngine({ script: await scriptFolder({ code: { when: "^chain", turns: [{ text: `Step one: read \`${chain}\` before it dismisses.` }] } }) });
  try {
    await openCanvas(page, agent);
    const panel = await openNewChat(page);
    await say(panel, "chain please");
    const code = panel.locator("[data-role='assistant'] .chat-markdown code");
    await expect(code).toHaveText(chain);
    expect(await breakMarks(code)).toEqual(["self.navigation|Controller.top|View|Controller.presented|View|Controller"]);
    const breaks = await lineBreaks(code);
    expect(breaks.length).toBeGreaterThan(0);
    for (const pair of breaks) expect(pair, `broke between "${pair}"`).toMatch(/^[a-z][A-Z]$/);
  } finally {
    await agent.dispose();
  }
});

test("a lowercase dotted package name in inline code wraps after a dot or before a capital, never mid-word", async ({ page }) => {
  const names = ["com.example.app.settings.NotificationPreferencesFragment", "org.example.billing.notifications.preferences", "self.navigationController"];
  const agent = await startAgentEngine({ script: await scriptFolder({ code: { when: "^package", turns: [{ text: `Open \`${names[0]}\` first, then \`${names[1]}\` and \`${names[2]}\`.` }] } }) });
  try {
    await openCanvas(page, agent);
    const panel = await openNewChat(page);
    await say(panel, "package please");
    const codes = panel.locator("[data-role='assistant'] .chat-markdown code");
    await expect(codes).toHaveText(names);
    expect(await breakMarks(codes)).toEqual(["com.|example.|app.|settings.|Notification|Preferences|Fragment", "org.|example.|billing.|notifications.|preferences", "self.navigation|Controller"]);
    const breaks = (await Promise.all([0, 1].map((index) => lineBreaks(codes.nth(index))))).flat();
    expect(breaks.length).toBeGreaterThan(0);
    for (const pair of breaks) expect(pair, `broke between "${pair}"`).toMatch(/^\.[a-z\dA-Z]$|^[a-z][A-Z]$/);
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
    const envBreaks = await lineBreaks(codes.nth(0));
    const hookBreaks = await lineBreaks(codes.nth(1));
    expect(envBreaks.length).toBeGreaterThan(0);
    for (const pair of envBreaks) expect(pair[0], `broke between "${pair}"`).toBe("_");
    expect(hookBreaks.length).toBeGreaterThan(0);
    for (const pair of hookBreaks) expect(pair, `broke between "${pair}"`).toMatch(/^[a-z][A-Z]$/);
    const breaks = await breakMarks(codes);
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

test("a wrapped inline code chip in a bulleted reply never reaches past its list item", async ({ page }) => {
  const names = ["mobile.settings.notifications.NotificationPreferencesFragment", "packages/engine/src/repositories/analysis-tools/placement/after-setup/sections/every-route/analysisTools.ts", "NEXT_PUBLIC_SUPABASE_ANON_KEY_FOR_LOCAL_DEVELOPMENT_ONLY_WITH_A_MUCH_LONGER_NAME"];
  const items = Array.from({ length: 36 }, (_, at) => `- ${"Open ".repeat(at % 12)}${"x".repeat(Math.floor(at / 12) * 2)} \`${names[at % names.length]}\``);
  const agent = await startAgentEngine({ script: await scriptFolder({ code: { when: "^bullets", turns: [{ text: items.join("\n") }] } }) });
  try {
    await openCanvas(page, agent);
    const panel = await openNewChat(page);
    await say(panel, "bullets please");
    const reply = panel.locator("[data-role='assistant'] .chat-markdown");
    await expect(reply.locator("li code")).toHaveCount(items.length);
    const { overhang, lineEnds } = await reply.evaluate((element) => {
      let overhang = 0;
      let lineEnds = 0;
      for (const code of element.querySelectorAll("li > code")) {
        const edge = code.closest("li")!.getBoundingClientRect().right;
        const rects = [...code.getClientRects()];
        lineEnds += rects.length - 1;
        for (const rect of rects) overhang = Math.max(overhang, rect.right - edge);
      }
      return { overhang, lineEnds };
    });
    expect(lineEnds).toBeGreaterThan(0);
    expect(overhang).toBeLessThanOrEqual(0.5);
  } finally {
    await agent.dispose();
  }
});

test("a short camelCase identifier in inline code moves whole to the next line instead of splitting at a line end", async ({ page }) => {
  const names = ["useState", "useLayoutEffect", "componentDidMount", "useImperativeHandle"];
  const lines = Array.from({ length: 48 }, (_, at) => `${"Step ".repeat(at % 16)}${"x".repeat(Math.floor(at / 16) * 3)} then call \`${names[at % names.length]}\` here`);
  const agent = await startAgentEngine({ script: await scriptFolder({ code: { when: "^hooks", turns: [{ text: lines.join("\n\n") }] } }) });
  try {
    await openCanvas(page, agent);
    const panel = await openNewChat(page);
    await say(panel, "hooks please");
    const codes = panel.locator("[data-role='assistant'] .chat-markdown code");
    await expect(codes).toHaveCount(lines.length);
    const { split, firstOnLine } = await codes.evaluateAll((elements) => ({
      split: elements.filter((element) => element.getClientRects().length > 1).map((element) => element.textContent),
      firstOnLine: elements.filter((element) => element.getBoundingClientRect().left - element.parentElement!.getBoundingClientRect().left < 2).length,
    }));
    expect(split).toEqual([]);
    expect(firstOnLine).toBeGreaterThan(0);
  } finally {
    await agent.dispose();
  }
});

test("a reply streaming in keeps every line it already shows where it is when its first inline code chip arrives", async ({ page }) => {
  const prose = Array.from({ length: 24 }, (_, at) => `${"x".repeat(at + 1)} ${"Unframed starts the dev server and waits for its port. ".repeat(2)}`).join("\n\n");
  const parts = [`${prose}\n\nThen set `, "`NEXT_PUBLIC_API_URL` in your environment."];
  const agent = await startAgentEngine({ script: await scriptFolder({ code: { when: "^stream", turns: [{ text: parts.join(""), stream: { parts, gapMs: 2_000 } }] } }) });
  try {
    await openCanvas(page, agent);
    const panel = await openNewChat(page);
    await say(panel, "stream it");
    const reply = panel.locator("[data-role='assistant'] .chat-markdown");
    await expect(reply).toContainText("Then set");
    await expect(reply.locator("code")).toHaveCount(0);
    const before = await lineStarts(reply);
    await expect(reply.locator("code")).toHaveCount(1);
    const after = await lineStarts(reply);
    expect(before).toHaveLength(25);
    expect(after.slice(0, 24)).toEqual(before.slice(0, 24));
    expect(after[24]!.filter((offset) => offset < "Then set ".length)).toEqual(before[24]);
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
