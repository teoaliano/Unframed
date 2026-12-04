import { resolve } from "./runtime.ts";
import { kitSummary } from "./summary.ts";
import type { Kit } from "./types.ts";

const PALETTE_LIMIT = 16;

const colourName = (path: string): string => path.replace(/^colou?r\//, "").split("/").join(" ").replace(/-/g, " ");

export const useKitPrompt = (kit: Kit, mode?: string, summary?: string): string => {
  const picked = mode !== undefined && kit.modes.includes(mode) ? mode : kit.modes[0];
  const palette: string[] = [];
  for (const token of kit.tokens) {
    if (token.type !== "color" || palette.length >= PALETTE_LIMIT) continue;
    const value = resolve(kit, token.path, picked);
    if (typeof value === "string") palette.push(`${colourName(token.path)} ${value}`);
  }
  const fonts = kitSummary(kit).fonts;
  return [
    `Follow the ${kit.name} brand.`,
    ...(palette.length === 0 ? [] : [`Palette: ${palette.join(", ")}.`]),
    ...(fonts.length === 0 ? [] : [`Fonts: ${fonts.join(", ")}.`]),
    ...(summary === undefined || summary.trim() === "" ? [] : [summary.trim()]),
  ].join("\n");
};
