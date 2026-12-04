import { readFile, readdir } from "node:fs/promises";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { NATIVE_EXAMPLES } from "../src/index.ts";

const folder = join(import.meta.dirname, "..", "..", "..", "apps", "ios", "Examples");

describe("the shared native examples", () => {
  it("match what the contracts write, so neither side drifts", async () => {
    const names = (await readdir(folder)).filter((name) => name.endsWith(".json")).sort();
    expect(names).toEqual(Object.keys(NATIVE_EXAMPLES).sort());
    for (const name of names) {
      expect(JSON.parse(await readFile(join(folder, name), "utf8")), name).toEqual(NATIVE_EXAMPLES[name]);
    }
  });
});
