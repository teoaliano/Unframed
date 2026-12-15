import { createRequire } from "node:module";
import type { Page } from "@playwright/test";
import { expect, test } from "./fixtures.ts";
import { openApp, openSettings, showSection, startSettingsEngine } from "./settings.ts";

type ShellState = Record<string, unknown>;
type ShellEvent = { readonly type: string } & Record<string, unknown>;

const shell = createRequire(import.meta.url);
const { paintScript } = shell("../../../apps/desktop/src/updates/pill.js") as { paintScript: (state: ShellState) => string };
const { initialState, reduce } = shell("../../../apps/desktop/src/updates/machine.js") as {
  initialState: (version: string) => ShellState;
  reduce: (state: ShellState, event: ShellEvent) => ShellState;
};

const stateAfter = (...events: ShellEvent[]): ShellState => events.reduce(reduce, initialState("0.0.27"));
const paint = (page: Page, state: ShellState) => page.evaluate(paintScript(state));
const enabled = { type: "enabled" };

const recordOpens = (page: Page) =>
  page.addInitScript(() => {
    const opened: string[] = [];
    (window as unknown as { opened: string[] }).opened = opened;
    window.open = (url?: string | URL) => {
      opened.push(String(url));
      return null;
    };
  });

const opened = (page: Page) => page.evaluate(() => (window as unknown as { opened: string[] }).opened);

test("General has no Updates block without the desktop shell", async ({ page }) => {
  const { engine } = await startSettingsEngine();
  try {
    await openApp(page, engine);
    const dialog = await openSettings(page);
    await showSection(dialog, "General");
    await expect(dialog.getByLabel("Output folder")).toBeVisible();
    await expect(dialog.getByRole("region", { name: "Updates" })).toHaveCount(0);
  } finally {
    await engine.dispose();
  }
});

test("General shows the version and the shell's update state, and its button asks the shell to check, download or restart", async ({ page }) => {
  const { engine } = await startSettingsEngine();
  try {
    await recordOpens(page);
    await openApp(page, engine);
    await paint(page, stateAfter(enabled));
    const dialog = await openSettings(page);
    await showSection(dialog, "General");
    const updates = dialog.getByRole("region", { name: "Updates" });
    const status = updates.getByRole("status");
    await expect(updates.getByTestId("app-version")).toHaveText("Unframed 0.0.27");
    await expect(status).toHaveText("Unframed checks for updates every hour.");

    await updates.getByRole("button", { name: "Check for updates" }).click();
    expect(await opened(page)).toEqual(["unframed-update://check"]);

    await paint(page, stateAfter(enabled, { type: "check-started" }));
    await expect(status).toHaveText("Checking for updates…");
    await expect(updates.getByRole("button", { name: "Check for updates" })).toBeDisabled();
    await expect(updates.getByRole("button", { name: "Check for updates" })).toHaveAttribute("aria-busy", "true");
    await expect(status.locator("svg")).toHaveCount(0);

    const at = new Date(2026, 11, 15, 16, 41).getTime();
    await paint(page, stateAfter(enabled, { type: "check-started" }, { type: "not-available", at }));
    await expect(status).toHaveText(/^You're up to date\. Last checked at \d{1,2}[:.]41/);
    await expect(updates.getByRole("button", { name: "Check for updates" })).toBeEnabled();

    await paint(page, stateAfter(enabled, { type: "check-started" }, { type: "check-failed", message: "net::ERR_INTERNET_DISCONNECTED", at }));
    await expect(status).toHaveText("Couldn't check for updates: net::ERR_INTERNET_DISCONNECTED");

    await paint(page, stateAfter(enabled, { type: "available", version: "0.0.28", at }));
    await expect(status).toHaveText("Unframed 0.0.28 is available.");
    await updates.getByRole("button", { name: "Download" }).click();

    await paint(page, stateAfter(enabled, { type: "available", version: "0.0.28", at }, { type: "download-started" }, { type: "progress", percent: 41.6 }));
    await expect(status).toHaveText("Downloading Unframed 0.0.28… 42%");
    await expect(updates.getByRole("button")).toHaveCount(0);

    await paint(page, stateAfter(enabled, { type: "downloaded", version: "0.0.28" }));
    await expect(status).toHaveText("Unframed 0.0.28 is ready. Restart to finish updating.");
    await updates.getByRole("button", { name: "Restart to update" }).click();

    expect(await opened(page)).toEqual(["unframed-update://check", "unframed-update://download", "unframed-update://install"]);
  } finally {
    await engine.dispose();
  }
});

test("a build that does not update itself shows its version and no button", async ({ page }) => {
  const { engine } = await startSettingsEngine();
  try {
    await openApp(page, engine);
    await paint(page, stateAfter());
    const dialog = await openSettings(page);
    await showSection(dialog, "General");
    const updates = dialog.getByRole("region", { name: "Updates" });
    await expect(updates.getByTestId("app-version")).toHaveText("Unframed 0.0.27");
    await expect(updates.getByRole("status")).toHaveText("This build does not update itself.");
    await expect(updates.getByRole("button")).toHaveCount(0);
  } finally {
    await engine.dispose();
  }
});
