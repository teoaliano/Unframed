import type { Page } from "@playwright/test";
import { fakeTailscale, MACHINE, nativeRequest } from "../../engine/test/nativeClient.ts";
import { expect, test } from "./fixtures.ts";
import { KEY, openApp, openSettings, showSection, startSettingsEngine } from "./settings.ts";

const section = (page: Page) => page.getByTestId("native-section");
const accessSwitch = (page: Page) => section(page).getByRole("switch", { name: "iPhone and iPad app" });

const openNativeSettings = async (page: Page) => {
  const dialog = await openSettings(page);
  await showSection(dialog, "iPhone and iPad app");
  return dialog;
};

test("turning the app on shows Pair a device, which shows a QR code and a six-digit code", async ({ page }) => {
  const tailscale = await fakeTailscale();
  const { engine } = await startSettingsEngine({ env: { UNFRAMED_TAILSCALE: tailscale.path } });
  try {
    await openApp(page, engine);
    await openNativeSettings(page);
    await accessSwitch(page).click();
    await expect(accessSwitch(page)).toBeChecked();
    await section(page).getByRole("button", { name: "Pair a device" }).click();
    const dialog = page.getByTestId("native-pair-dialog");
    await expect(dialog.getByTestId("native-qr")).toBeVisible();
    await expect(dialog.getByTestId("native-code")).toHaveText(/^\d{6}$/);
    await expect(dialog).toContainText(MACHINE);
  } finally {
    await engine.dispose();
  }
});

test("a device that pairs shows in the list with its kind, and Remove cuts it off", async ({ page }) => {
  const tailscale = await fakeTailscale();
  const { engine } = await startSettingsEngine({ env: { UNFRAMED_TAILSCALE: tailscale.path }, dotenv: `OPENROUTER_API_KEY=${KEY}\nNATIVE_ACCESS=on\n` });
  try {
    await openApp(page, engine);
    await openNativeSettings(page);
    await section(page).getByRole("button", { name: "Pair a device" }).click();
    const code = (await page.getByTestId("native-code").textContent())!;
    const status = await (await engine.rpc()).call("native.status");
    const paired = await nativeRequest(status.appPort!, "/api/native/pair", { body: { code, name: "Kitchen iPad", kind: "ipad" } });
    expect(paired.status).toBe(200);
    await expect(page.getByTestId("native-pair-dialog")).toBeHidden();
    const row = section(page).getByTestId("native-device");
    await expect(row).toContainText("Kitchen iPad");
    await expect(row).toContainText("iPad");
    await row.getByRole("button", { name: "Remove" }).click();
    await row.getByRole("button", { name: "Yes, remove" }).click();
    await expect(section(page).getByTestId("native-device")).toHaveCount(0);
  } finally {
    await engine.dispose();
  }
});

test("without Tailscale it says so in one line with a link, and offers no pair button", async ({ page }) => {
  const { engine } = await startSettingsEngine({ env: { UNFRAMED_TAILSCALE: "/nowhere/tailscale" }, dotenv: `OPENROUTER_API_KEY=${KEY}\nNATIVE_ACCESS=on\n` });
  try {
    await openApp(page, engine);
    await openNativeSettings(page);
    await expect(section(page).getByTestId("native-tailscale-missing")).toContainText("Tailscale isn't installed or isn't signed in on this machine.");
    await expect(section(page).getByRole("link", { name: "Get Tailscale" })).toHaveAttribute("href", "https://tailscale.com/download");
    await expect(section(page).getByRole("button", { name: "Pair a device" })).toHaveCount(0);
  } finally {
    await engine.dispose();
  }
});

test("on a machine with no desktop, Settings hides Browse and Connect OpenRouter", async ({ page }) => {
  const { engine } = await startSettingsEngine({ key: false, env: { UNFRAMED_NO_DESKTOP: "1" } });
  try {
    await openApp(page, engine);
    const dialog = await openSettings(page);
    await showSection(dialog, "Generation");
    await expect(dialog.getByRole("button", { name: "Connect OpenRouter" })).toHaveCount(0);
    await showSection(dialog, "General");
    await expect(dialog.getByLabel("Output folder")).toBeVisible();
    await expect(dialog.getByRole("button", { name: "Browse…" })).toHaveCount(0);
  } finally {
    await engine.dispose();
  }
});

test("with a desktop, the same Settings offer Browse and Connect OpenRouter", async ({ page }) => {
  const { engine } = await startSettingsEngine({ key: false });
  try {
    await openApp(page, engine);
    const dialog = await openSettings(page);
    await showSection(dialog, "Generation");
    await expect(dialog.getByRole("button", { name: "Connect OpenRouter" })).toBeVisible();
    await showSection(dialog, "General");
    await expect(dialog.getByRole("button", { name: "Browse…" })).toBeVisible();
  } finally {
    await engine.dispose();
  }
});
