import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { extractionDraft, KIT_EXTRACT_PROMPT, KIT_EXTRACT_SYSTEM_PROMPT, KIT_SUMMARY_PROMPT, KIT_SUMMARY_SYSTEM_PROMPT, kitExtractPrompt, parseExtraction, referenceValues, type Kit } from "../../src/index.ts";

const blocks = (file: string): string[] => {
  const text = readFileSync(join(import.meta.dirname, "../../../../assets/prompts", file), "utf8");
  return [...text.matchAll(/^(`{3,})text\n([\s\S]*?)\n\1$/gm)].map((match) => match[2]!);
};

const EMPTY: Kit = { format: 1, name: "Vercel", modes: ["default"], tokens: [] };

describe("the kit jobs (kits v2, tasks 17 and 18)", () => {
  it("hold the assets' text", () => {
    expect([KIT_EXTRACT_SYSTEM_PROMPT, KIT_EXTRACT_PROMPT, KIT_SUMMARY_SYSTEM_PROMPT, KIT_SUMMARY_PROMPT]).toEqual(blocks("kit-jobs.md"));
    expect(kitExtractPrompt("Use $& black.")).toBe("Extract the design tokens from this brand file:\n\nUse $& black.");
  });

  it("reads the agent's JSON, fenced or bare, and drops entries it cannot use", () => {
    const answer = 'Here:\n```json\n{"name":"Vercel","modes":["light","dark"],"tokens":[{"path":"color/background","type":"color","values":{"light":"#FFFFFF","dark":"#000000"}},{"path":"radius/control","type":"dimension","value":"6px"},{"path":"x","type":"nope","value":1},{"path":"y","type":"color"}]}\n```';
    expect(parseExtraction(answer)).toEqual({
      name: "Vercel",
      modes: ["light", "dark"],
      tokens: [
        { path: "color/background", type: "color", values: { light: "#FFFFFF", dark: "#000000" } },
        { path: "radius/control", type: "dimension", value: "6px" },
      ],
    });
    expect(parseExtraction("I could not read it.")).toBeUndefined();
  });

  it("builds a draft with the themes as modes, skipping a token that breaks a rule", () => {
    const draft = extractionDraft(EMPTY, {
      modes: ["light", "dark"],
      tokens: [
        { path: "color/background", type: "color", values: { light: "#FFFFFF", dark: "#000000" } },
        { path: "radius/control", type: "dimension", value: "6px" },
        { path: "color/bad", type: "color", value: "not a colour" },
      ],
    });
    expect(draft.kit.modes).toEqual(["light", "dark"]);
    expect(draft.kit.tokens.map((token) => token.path)).toEqual(["color/background", "radius/control"]);
    expect(draft).toMatchObject({ added: 2, skipped: 1 });
  });

  it("puts token references in the guidance for colour values one token owns, and leaves the rest as written", () => {
    const kit: Kit = {
      format: 1,
      name: "Vercel",
      modes: ["light", "dark"],
      tokens: [
        { path: "color/background", type: "color", values: { light: "#FFFFFF", dark: "#000000" } },
        { path: "color/text", type: "color", value: "#171717" },
        { path: "color/also-text", type: "color", value: "#171717" },
      ],
    };
    expect(referenceValues("Pure white (#ffffff) behind #171717 ink, not #FFFFFF0 or #FFFFFFAA.", kit)).toBe("Pure white (var(--color-background)) behind #171717 ink, not #FFFFFF0 or #FFFFFFAA.");
  });
});
