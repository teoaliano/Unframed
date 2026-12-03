import { resolve } from "./runtime.ts";
import type { Kit, Token } from "./types.ts";

interface KitLike {
  readonly name: string;
  readonly modes: ReadonlyArray<string>;
  readonly tokens: ReadonlyArray<Token>;
}

export interface KitSummary {
  readonly swatches: ReadonlyArray<string>;
  readonly fonts: ReadonlyArray<string>;
}

const asKit = (kit: KitLike): Kit => ({ format: 1, name: kit.name, modes: [...kit.modes], tokens: [...kit.tokens] });

const firstFamily = (family: string): string => (family.split(",")[0] ?? "").trim().replace(/^["']|["']$/g, "");

/** A kit at a glance: its distinct colours in the first mode, and the font families it names. */
export const kitSummary = (kit: KitLike, limit = 8): KitSummary => {
  const full = asKit(kit);
  const swatches: string[] = [];
  const fonts: string[] = [];
  for (const token of full.tokens) {
    const value = resolve(full, token.path);
    if (token.type === "color" && typeof value === "string" && !swatches.includes(value) && swatches.length < limit) swatches.push(value);
    const family = token.type === "fontFamily" && typeof value === "string" ? value : token.type === "textStyle" && typeof value === "object" ? value.fontFamily : undefined;
    const name = family === undefined ? "" : firstFamily(family);
    if (name !== "" && !fonts.includes(name)) fonts.push(name);
  }
  return { swatches, fonts };
};

/** The fonts as one line: "Inter, Fraunces", or "Inter and 2 more" past two. */
export const fontsLine = (fonts: ReadonlyArray<string>): string =>
  fonts.length === 0 ? "No type set" : fonts.length <= 2 ? fonts.join(", ") : `${fonts.slice(0, 2).join(", ")} and ${fonts.length - 2} more`;
