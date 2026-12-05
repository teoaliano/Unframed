import type { Locator, Page } from "@playwright/test";
import { expect } from "./fixtures.ts";

/** The sidebar's Design system icon, which opens and closes the kit panel. */
export const designSystemButton = (page: Page): Locator => page.getByTestId("sidebar").getByRole("button", { name: "Design system" });

/** The sidebar's Design system panel. */
export const kitPanel = (page: Page): Locator => page.getByTestId("sidebar-panel").getByTestId("kit-panel");

/** Opens the sidebar's Design system panel, leaving it open when it already is. */
export const openKitPanel = async (page: Page): Promise<Locator> => {
  const icon = designSystemButton(page);
  if ((await icon.getAttribute("aria-pressed")) !== "true") await icon.click();
  await expect(kitPanel(page)).toBeVisible();
  return kitPanel(page);
};

/** Opens the Kit dialog from the Design system panel's Edit kit. */
export const openKitDialog = async (page: Page): Promise<void> => {
  await (await openKitPanel(page)).getByRole("button", { name: "Edit kit" }).click();
};
