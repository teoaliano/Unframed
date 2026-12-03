import { describe, expect, it } from "vitest";
import { fontsLine, fontsLineParts, kitSummary } from "../../src/kits/summary.ts";

const kit = {
  name: "Brand",
  modes: ["light", "dark"],
  tokens: [
    { path: "color/brand/primary", type: "color" as const, values: { light: "#1a73e8", dark: "#8ab4f8" } },
    { path: "color/brand/accent", type: "color" as const, value: "{color/brand/primary}" },
    { path: "color/surface", type: "color" as const, value: "#ffffff" },
    { path: "font/body", type: "fontFamily" as const, value: "'Inter', system-ui, sans-serif" },
    {
      path: "text/heading",
      type: "textStyle" as const,
      value: { fontFamily: "Fraunces, serif", fontSize: "32px", fontWeight: 600, lineHeight: 1.2, letterSpacing: "0" },
    },
    { path: "text/caption", type: "textStyle" as const, value: { fontFamily: "{font/body}", fontSize: "12px", fontWeight: 400, lineHeight: 1.4, letterSpacing: "0" } },
    { path: "dimension/space/md", type: "dimension" as const, value: "16px" },
  ],
};

describe("kitSummary", () => {
  it("lists each distinct colour once, in the first mode, with aliases resolved", () => {
    expect(kitSummary(kit).swatches).toEqual(["#1a73e8", "#ffffff"]);
  });

  it("names each font family once, the first family of a stack", () => {
    expect(kitSummary(kit).fonts).toEqual(["Inter", "Fraunces"]);
  });

  it("stops at the limit of swatches", () => {
    expect(kitSummary(kit, 1).swatches).toEqual(["#1a73e8"]);
  });

  it("is empty for a kit with no colours or type", () => {
    expect(kitSummary({ name: "Empty", modes: ["default"], tokens: [] })).toEqual({ swatches: [], fonts: [] });
  });
});

describe("fontsLine", () => {
  it("says so when there is no type, lists up to two, and counts the rest", () => {
    expect(fontsLine([])).toBe("No type set");
    expect(fontsLine(["Inter", "Fraunces"])).toBe("Inter, Fraunces");
    expect(fontsLine(["Inter", "Fraunces", "Mono", "Serif"])).toBe("Inter, Fraunces and 2 more");
  });

  it("keeps the count of the rest apart from the names", () => {
    expect(fontsLineParts([])).toEqual({ names: "No type set", more: "" });
    expect(fontsLineParts(["Inter", "Fraunces"])).toEqual({ names: "Inter, Fraunces", more: "" });
    expect(fontsLineParts(["Söhne Breit", "GT Sectra Display", "IBM Plex Mono", "Noto Sans"])).toEqual({ names: "Söhne Breit, GT Sectra Display", more: " and 2 more" });
  });
});
