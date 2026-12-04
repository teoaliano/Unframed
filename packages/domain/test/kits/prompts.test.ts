import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { KIT_OPS_DESCRIPTION, KIT_READ_DESCRIPTION, KIT_READ_V2_DESCRIPTION, KIT_V2_ARGUMENTS, KIT_WRITE_DESCRIPTION, KIT_WRITE_V2_DESCRIPTION, PAGE_KIT_DESCRIPTION } from "../../src/index.ts";


const blocks = (file: string): string[] => {
  const text = readFileSync(join(import.meta.dirname, "../../../../assets/prompts", file), "utf8");
  return [...text.matchAll(/^(`{3,})text\n([\s\S]*?)\n\1$/gm)].map((match) => match[2]!);
};

describe("the kit tools' model-facing text is the assets' text", () => {
  it("holds kit_read's and kit_write's descriptions and the ops argument", () => {
    expect([KIT_READ_DESCRIPTION, KIT_WRITE_DESCRIPTION, KIT_OPS_DESCRIPTION]).toEqual(blocks("kit-tools.md").slice(0, 3));
  });

  it("holds the app-wide kit tools' descriptions and arguments", () => {
    expect([KIT_READ_V2_DESCRIPTION, KIT_WRITE_V2_DESCRIPTION, PAGE_KIT_DESCRIPTION, ...Object.values(KIT_V2_ARGUMENTS)]).toEqual(blocks("kit-tools.md").slice(3));
  });
});
