import { describe, expect, it } from "vitest";
import {
  canDeleteCanvasPage,
  canvasPageCopyName,
  canvasPageKind,
  canvasPageLabel,
  canvasPageLanding,
  newCanvasPageName,
  pageOfShapes,
  planCanvasPageRename,
} from "../src/index.ts";

describe("a page's name decides what its row is", () => {
  it.each([
    ["Page 1", "page", "Page 1"],
    ["---", "divider", ""],
    ["  ------ ", "divider", ""],
    ["--", "page", "--"],
    ["--- notes", "page", "--- notes"],
    ["# Moodboards", "title", "Moodboards"],
    ["#Moodboards", "title", "Moodboards"],
    ["## Shots", "title", "Shots"],
    ["#", "title", "Untitled"],
    ["Shot #2", "page", "Shot #2"],
  ])("%j is a %s labelled %j", (name, kind, label) => {
    expect(canvasPageKind(name)).toBe(kind);
    expect(canvasPageLabel(name)).toBe(label);
  });
});

describe("naming new pages and copies", () => {
  it("numbers a new page after the pages, skipping dividers, titles and names in use", () => {
    expect(newCanvasPageName(["Page 1"])).toBe("Page 2");
    expect(newCanvasPageName(["Page 1", "---", "# Shots", "Hero"])).toBe("Page 3");
    expect(newCanvasPageName(["Page 2", "Page 3"])).toBe("Page 4");
  });

  it("calls a copy of a page its name with copy, numbered once taken, and keeps a divider or title as it is", () => {
    expect(canvasPageCopyName("Hero", ["Hero"])).toBe("Hero copy");
    expect(canvasPageCopyName("Hero", ["Hero", "Hero copy"])).toBe("Hero copy 2");
    expect(canvasPageCopyName("---", ["---"])).toBe("---");
    expect(canvasPageCopyName("# Shots", ["# Shots"])).toBe("# Shots");
  });
});

describe("renaming a page", () => {
  it("does nothing for an empty or unchanged name", () => {
    expect(planCanvasPageRename("Hero", "   ", false)).toEqual({ kind: "none" });
    expect(planCanvasPageRename("Hero", " Hero ", true)).toEqual({ kind: "none" });
  });

  it("renames, trimmed, and turns an empty page into a divider or title", () => {
    expect(planCanvasPageRename("Hero", " Hero v2 ", true)).toEqual({ kind: "rename", name: "Hero v2" });
    expect(planCanvasPageRename("Page 2", "---", false)).toEqual({ kind: "rename", name: "---" });
    expect(planCanvasPageRename("Page 2", "# Shots", false)).toEqual({ kind: "rename", name: "# Shots" });
  });

  it("keeps a page with shapes, and puts the divider or title above it instead", () => {
    expect(planCanvasPageRename("Hero", "---", true)).toEqual({ kind: "insert-above", name: "---" });
    expect(planCanvasPageRename("Hero", "# Shots", true)).toEqual({ kind: "insert-above", name: "# Shots" });
  });

  it("turns a title back into a page", () => {
    expect(planCanvasPageRename("# Shots", "Shots", false)).toEqual({ kind: "rename", name: "Shots" });
  });
});

describe("leaving a page", () => {
  const pages = [
    { id: "a", name: "# Shots" },
    { id: "b", name: "Hero" },
    { id: "c", name: "---" },
    { id: "d", name: "Detail" },
    { id: "e", name: "Close" },
  ];

  it("lands on the nearest page that opens, above on a tie", () => {
    expect(canvasPageLanding(pages, "d")).toBe("e");
    expect(canvasPageLanding(pages, "e")).toBe("d");
    expect(canvasPageLanding(pages, "b")).toBe("d");
    expect(canvasPageLanding(pages, "missing")).toBe("b");
    expect(canvasPageLanding([{ id: "a", name: "---" }, { id: "b", name: "Hero" }], "b")).toBeUndefined();
  });

  it("deletes any divider or title, and a page while another page remains", () => {
    expect(canDeleteCanvasPage(pages, "a")).toBe(true);
    expect(canDeleteCanvasPage(pages, "b")).toBe(true);
    expect(canDeleteCanvasPage([{ id: "a", name: "---" }, { id: "b", name: "Hero" }], "b")).toBe(false);
    expect(canDeleteCanvasPage(pages, "missing")).toBe(false);
  });
});

describe("the page a run lands on", () => {
  const records = [
    { id: "page:b", typeName: "page", name: "Second", index: "a2" },
    { id: "page:t", typeName: "page", name: "# Shots", index: "a0" },
    { id: "page:a", typeName: "page", name: "First", index: "a1" },
    { id: "shape:frame", typeName: "shape", parentId: "page:b" },
    { id: "shape:inside", typeName: "shape", parentId: "shape:frame" },
    { id: "shape:loose", typeName: "shape", parentId: "page:a" },
  ];

  it("is the page of the first source found, through any frame it sits in", () => {
    expect(pageOfShapes(records, ["shape:inside", "shape:loose"])).toBe("page:b");
    expect(pageOfShapes(records, ["shape:gone", undefined, "shape:loose"])).toBe("page:a");
  });

  it("is the first page that opens when no source is on the board, and page:page on an empty room", () => {
    expect(pageOfShapes(records, [])).toBe("page:a");
    expect(pageOfShapes([], ["shape:x"])).toBe("page:page");
  });
});
