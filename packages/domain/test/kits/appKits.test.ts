import { describe, expect, it } from "vitest";
import { kitStampText, useKitPrompt, type Kit } from "../../src/index.ts";

const kit: Kit = {
  format: 1,
  name: "Vercel",
  modes: ["light", "dark"],
  tokens: [
    { path: "color/background", type: "color", values: { light: "#FFFFFF", dark: "#000000" } },
    { path: "color/text/primary", type: "color", values: { light: "#171717", dark: "#EDEDED" } },
    { path: "color/accent", type: "color", value: "{color/text/primary}" },
    { path: "radius/control", type: "dimension", value: "6px" },
    { path: "text/body", type: "textStyle", value: { fontFamily: "Geist, sans-serif", fontSize: "16px", fontWeight: 400, lineHeight: 1.5, letterSpacing: "0" } },
    { path: "font/mono", type: "fontFamily", value: "'Geist Mono', monospace" },
  ],
};

describe("the Use kit prompt text (kits v2, task 21)", () => {
  it("names the palette for the mode with hex values, the fonts, then the summary", () => {
    expect(useKitPrompt(kit, "dark", "Stark black and white, one accent.")).toBe(
      [
        "Follow the Vercel brand.",
        "Palette: background #000000, text primary #EDEDED, accent #EDEDED.",
        "Fonts: Geist, Geist Mono.",
        "Stark black and white, one accent.",
      ].join("\n"),
    );
  });

  it("takes the first mode for an unknown one, and leaves out what the kit does not have", () => {
    const bare: Kit = { format: 1, name: "Bare", modes: ["default"], tokens: [{ path: "color/ink", type: "color", value: "#111111" }] };
    expect(useKitPrompt(bare, "dark")).toBe("Follow the Bare brand.\nPalette: ink #111111.");
    expect(useKitPrompt({ ...bare, tokens: [] })).toBe("Follow the Bare brand.");
    expect(useKitPrompt(kit, "sepia")).toContain("background #FFFFFF");
  });
});

describe("the kit stamp a person reads (kits v2, task 23)", () => {
  it("reads Kit: name and version, and keeps the name of a deleted kit", () => {
    expect(kitStampText({ id: "vercel", name: "Vercel", version: 3 }, true)).toBe("Kit: Vercel v3");
    expect(kitStampText({ id: "vercel", name: "Vercel", version: 3 }, false)).toBe("Kit: Vercel (deleted)");
  });
});
