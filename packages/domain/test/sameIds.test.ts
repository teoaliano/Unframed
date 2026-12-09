import { describe, expect, it } from "vitest";
import { sameIds } from "../src/index.ts";

describe("sameIds", () => {
  it.each<[string, string[], string[], boolean]>([
    ["two empty lists", [], [], true],
    ["the same ids in the same order", ["a", "b", "c"], ["a", "b", "c"], true],
    ["the same ids in another order", ["a", "b"], ["b", "a"], false],
    ["a list and its prefix", ["a", "b"], ["a"], false],
    ["lists that differ in one id", ["a", "b"], ["a", "c"], false],
    ["a repeated id against a single one", ["a", "a"], ["a"], false],
  ])("%s", (_case, a, b, same) => {
    expect(sameIds(a, b)).toBe(same);
    expect(sameIds(b, a)).toBe(same);
  });
});
