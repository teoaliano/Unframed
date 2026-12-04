import { describe, expect, it } from "vitest";
import {
  addFolder,
  countLabel,
  forgetMember,
  looseProjects,
  moveProject,
  NO_HOME_FOLDERS,
  projectsIn,
  readHomeFolders,
  renameMember,
  updateFolder,
  updatedLabel,
} from "../src/index.ts";

const saved = {
  folders: [
    { id: "a", name: "Brand", color: "#D6409F" },
    { id: "b", name: "Experiments" },
  ],
  members: { portfolio: "a", tattoo: "b" },
};

describe("readHomeFolders", () => {
  it.each([undefined, null, "folders", 3, [], {}])("reads %j, as an install from before folders has, as no folders", (value) => {
    expect(readHomeFolders(value)).toEqual(NO_HOME_FOLDERS);
  });

  it("keeps saved folders and members, lowercasing the colour", () => {
    expect(readHomeFolders(saved)).toEqual({
      folders: [
        { id: "a", name: "Brand", color: "#d6409f" },
        { id: "b", name: "Experiments" },
      ],
      members: { portfolio: "a", tattoo: "b" },
    });
  });

  it("drops broken folders, a bad colour, duplicate ids and members of folders that are gone", () => {
    const read = readHomeFolders({
      folders: [{ id: "a", name: "  ", color: "red" }, { id: "a", name: "Again" }, { name: "No id" }, "text", { id: "c", name: "Clients" }],
      members: { portfolio: "a", tattoo: "gone", comfy: 3 },
    });
    expect(read).toEqual({ folders: [{ id: "a", name: "Untitled folder" }, { id: "c", name: "Clients" }], members: { portfolio: "a" } });
  });
});

describe("folder changes", () => {
  const state = readHomeFolders(saved);

  it("adds a folder first", () => {
    expect(addFolder(state, { id: "n", name: "New" }).folders.map((folder) => folder.id)).toEqual(["n", "a", "b"]);
  });

  it("renames a folder, keeping the old name for an empty one", () => {
    expect(updateFolder(state, "b", { name: "  Tests " }).folders[1]).toEqual({ id: "b", name: "Tests" });
    expect(updateFolder(state, "b", { name: " " }).folders[1]).toEqual({ id: "b", name: "Experiments" });
  });

  it("sets and clears a folder colour", () => {
    expect(updateFolder(state, "b", { color: "#3E63DD" }).folders[1]).toEqual({ id: "b", name: "Experiments", color: "#3e63dd" });
    expect(updateFolder(state, "a", { color: null }).folders[0]).toEqual({ id: "a", name: "Brand" });
  });

  it("moves a project into a folder and out again, ignoring an unknown folder", () => {
    expect(moveProject(state, "comfy", "a").members).toEqual({ portfolio: "a", tattoo: "b", comfy: "a" });
    expect(moveProject(state, "portfolio", undefined).members).toEqual({ tattoo: "b" });
    expect(moveProject(state, "comfy", "missing").members).toEqual({ portfolio: "a", tattoo: "b" });
  });

  it("follows a renamed project and forgets a deleted one", () => {
    expect(renameMember(state, "portfolio", "folio").members).toEqual({ tattoo: "b", folio: "a" });
    expect(renameMember(state, "comfy", "cosy")).toBe(state);
    expect(forgetMember(state, "tattoo").members).toEqual({ portfolio: "a" });
  });

  it("splits projects into a folder's and the loose ones", () => {
    const projects = ["comfy", "portfolio", "tattoo"];
    expect(projectsIn(state, "a", projects)).toEqual(["portfolio"]);
    expect(looseProjects(state, projects)).toEqual(["comfy"]);
  });

  it("keeps a project named after a built-in object property", () => {
    const projects = ["constructor", "tostring", "toString", "valueOf", "__proto__", "hasOwnProperty"];
    expect(looseProjects(state, projects)).toEqual(projects);
    expect(projectsIn(state, "a", projects)).toEqual([]);
    const moved = moveProject(moveProject(state, "constructor", "a"), "__proto__", "b");
    expect(projectsIn(moved, "a", projects)).toEqual(["constructor"]);
    expect(projectsIn(moved, "b", projects)).toEqual(["__proto__"]);
    expect(looseProjects(moved, projects)).toEqual(["tostring", "toString", "valueOf", "hasOwnProperty"]);
    expect(renameMember(state, "valueOf", "values")).toBe(state);
    expect(projectsIn(renameMember(moved, "__proto__", "proto"), "b", ["proto", "__proto__"])).toEqual(["proto"]);
    expect(projectsIn(readHomeFolders(JSON.parse(JSON.stringify(moved))), "b", projects)).toEqual(["__proto__"]);
  });

  it("counts in words", () => {
    expect(countLabel(1, "project", "projects")).toBe("1 project");
    expect(countLabel(0, "project", "projects")).toBe("0 projects");
    expect(countLabel(1284, "image", "images")).toBe("1,284 images");
  });

  it("says how long ago a project was updated, never in the future", () => {
    const now = Date.UTC(2026, 11, 4, 12);
    expect(updatedLabel(undefined, now)).toBeUndefined();
    expect(updatedLabel(now - 30_000, now)).toBe("Just now");
    expect(updatedLabel(now - 5 * 60_000, now)).toBe("5 minutes ago");
    expect(updatedLabel(now - 86_400_000, now)).toBe("yesterday");
    expect(updatedLabel(now + 3 * 86_400_000, now)).toBe("Just now");
  });
});
