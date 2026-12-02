import { describe, expect, it } from "vitest";
import { designLink, parseDesignLink } from "../src/index.ts";

describe("design links", () => {
  it("builds a project, a page and a shapes link", () => {
    expect(designLink({ kind: "project", project: "product-shots" })).toBe("unframed://project/product-shots");
    expect(designLink({ kind: "page", project: "product-shots", shape: "shape:landing" })).toBe("unframed://project/product-shots/page/landing");
    expect(designLink({ kind: "shapes", project: "default", shapes: ["shape:a1", "b2"] })).toBe("unframed://project/default/shapes/a1,b2");
  });

  it("reads back what it builds", () => {
    const links = [
      { kind: "project", project: "default" },
      { kind: "page", project: "default", shape: "landing" },
      { kind: "shapes", project: "summer-2026", shapes: ["a1", "b_2-x"] },
    ] as const;
    for (const link of links) expect(parseDesignLink(designLink(link))).toEqual(link);
  });

  it("forgives the edges a paste brings: spaces, a trailing slash, the scheme's case and a shape: prefix", () => {
    expect(parseDesignLink("  unframed://project/default/  \n")).toEqual({ kind: "project", project: "default" });
    expect(parseDesignLink("UNFRAMED://project/default/page/shape:landing")).toEqual({ kind: "page", project: "default", shape: "landing" });
    expect(parseDesignLink("unframed://project/default/shapes/a,a,b")).toEqual({ kind: "shapes", project: "default", shapes: ["a", "b"] });
  });

  it("refuses anything that is not an Unframed link", () => {
    for (const text of [
      "",
      "default",
      "https://example.com/project/default",
      "unframed://default",
      "unframed://project/",
      "unframed://project/Not A Slug",
      "unframed://project/default/page",
      "unframed://project/default/page/",
      "unframed://project/default/frame/a1",
      "unframed://project/default/page/a1/extra",
      "unframed://project/default/shapes/a,,b",
      "unframed://project/default/page/%E0%A4%A",
    ]) {
      expect(parseDesignLink(text), text).toBeUndefined();
    }
  });
});
