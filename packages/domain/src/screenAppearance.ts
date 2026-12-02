export type ScreenAppearance = "light" | "dark";

export const SCREEN_APPEARANCE_KEY = "screens.appearance";

export const screenAppearanceOf = (value: unknown): ScreenAppearance | undefined => (value === "light" || value === "dark" ? value : undefined);
