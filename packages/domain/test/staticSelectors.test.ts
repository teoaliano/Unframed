import { describe, expect, it } from "vitest";
import { hasPseudoClass, resolvedSelector, selectorSpecificity, splitPseudoElement, splitSelectorList } from "../src/index.ts";

describe("splitSelectorList", () => {
  it("splits at top-level commas only", () => {
    expect(splitSelectorList(".a, :is(.b, .c) > d,[title='x, y'], .e\\,f")).toEqual([".a", ":is(.b, .c) > d", "[title='x, y']", ".e\\,f"]);
  });

  it("keeps commas inside :has() and nested brackets", () => {
    expect(splitSelectorList(":is(.wrap:has([data-x=\"a,b\"]) *):is(input), .card:has(> img)::after")).toEqual([':is(.wrap:has([data-x="a,b"]) *):is(input)', ".card:has(> img)::after"]);
  });
});

describe("splitPseudoElement", () => {
  it("peels a trailing pseudo-element and what follows it", () => {
    expect(splitPseudoElement(".card:has(> img)::after")).toEqual({ origin: ".card:has(> img)", pseudo: "::after" });
    expect(splitPseudoElement(".x:has(y)::-webkit-scrollbar-thumb:hover")).toEqual({ origin: ".x:has(y)", pseudo: "::-webkit-scrollbar-thumb:hover" });
    expect(splitPseudoElement(".x:has(y):before")).toEqual({ origin: ".x:has(y)", pseudo: ":before" });
    expect(splitPseudoElement("input:has(+ p)::placeholder")).toEqual({ origin: "input:has(+ p)", pseudo: "::placeholder" });
  });

  it("leaves selectors with no pseudo-element whole, and ignores colons in brackets and arguments", () => {
    expect(splitPseudoElement('.a:has([data-x="::after"]):hover')).toEqual({ origin: '.a:has([data-x="::after"]):hover', pseudo: "" });
    expect(splitPseudoElement(".before:has(.after)")).toEqual({ origin: ".before:has(.after)", pseudo: "" });
  });
});

describe("selectorSpecificity", () => {
  it("counts ids, classes, attributes, pseudo-classes and types", () => {
    expect(selectorSpecificity("#a .b[c] d:hover")).toEqual([1, 3, 1]);
    expect(selectorSpecificity("*")).toEqual([0, 0, 0]);
    expect(selectorSpecificity("svg|rect *|*")).toEqual([0, 0, 1]);
    expect(selectorSpecificity("a::before")).toEqual([0, 0, 2]);
    expect(selectorSpecificity("a:after")).toEqual([0, 0, 2]);
  });

  it("takes the largest argument of :is, :not and :has, and nothing from :where", () => {
    expect(selectorSpecificity(":is(.wrap:has([data-x]) *):is(input)")).toEqual([0, 2, 1]);
    expect(selectorSpecificity(".card:has(> img)")).toEqual([0, 1, 1]);
    expect(selectorSpecificity(":not(#a, .b)")).toEqual([1, 0, 0]);
    expect(selectorSpecificity(":where(#a .b) p")).toEqual([0, 0, 1]);
  });

  it("adds the selector of :nth-child(... of S) to its pseudo-class", () => {
    expect(selectorSpecificity("li:nth-child(2n+1 of .x, #y)")).toEqual([1, 1, 1]);
    expect(selectorSpecificity("li:nth-child(2n+1)")).toEqual([0, 1, 1]);
  });

  it("skips escapes and strings", () => {
    expect(selectorSpecificity(".md\\:flex:has(.x)")).toEqual([0, 2, 0]);
    expect(selectorSpecificity('[title="#a .b"]')).toEqual([0, 1, 0]);
  });
});

describe("resolvedSelector", () => {
  it("keeps the specificity it replaces", () => {
    const resolved = resolvedSelector("data-uf-has", "h3", [1, 2, 1]);
    expect(resolved).toBe(':where([data-uf-has~="h3"]):not(#uf-none):not(.uf-none):not(.uf-none):not(uf-none)');
    expect(selectorSpecificity(resolved)).toEqual([1, 2, 1]);
    expect(hasPseudoClass(resolved)).toBe(false);
  });

  it("finds :has( in any case", () => {
    expect(hasPseudoClass(".a:HAS(b)")).toBe(true);
    expect(hasPseudoClass(".has .x")).toBe(false);
  });
});
