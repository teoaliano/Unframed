import { describe, expect, it } from "vitest";
import { chatAge, chatListSections, chatWaits, type ListChat } from "../../src/index.ts";

const now = new Date(2026, 11, 3, 15, 0);

const at = (days: number, hours = 0) => new Date(2026, 11, 3 - days, 15 - hours, 0).toISOString();

const chat = (id: string, updatedAt: string, fields: Partial<ListChat> = {}): ListChat => ({
  id,
  title: id,
  preview: "",
  tags: [],
  status: "idle",
  hasPendingApproval: false,
  hasPendingUserInput: false,
  createdAt: updatedAt,
  updatedAt,
  ...fields,
});

const sections = (chats: ReadonlyArray<ListChat>, selected: ReadonlyArray<string> = [], onSelection = true) =>
  chatListSections({ chats, selected, onSelection, now }).map(({ section, chats: listed }) => [section, listed.map((each) => each.id)]);

describe("chat list sections", () => {
  it("puts running and waiting chats first, then groups the rest by the day they last moved, latest first", () => {
    const chats = [
      chat("old", at(30)),
      chat("today-early", at(0, 5)),
      chat("today-late", at(0, 1)),
      chat("yesterday", at(1)),
      chat("week", at(4)),
      chat("running", at(9), { status: "running" }),
      chat("approval", at(2), { hasPendingApproval: true }),
      chat("question", at(12), { hasPendingUserInput: true }),
    ];
    expect(sections(chats)).toEqual([
      ["Active", ["approval", "running", "question"]],
      ["Today", ["today-late", "today-early"]],
      ["Yesterday", ["yesterday"]],
      ["Previous 7 days", ["week"]],
      ["Older", ["old"]],
    ]);
  });

  it("leaves out empty sections and shows nothing for no chats", () => {
    expect(sections([chat("a", at(0))])).toEqual([["Today", ["a"]]]);
    expect(sections([])).toEqual([]);
  });

  it("shows only the chats on the selection while the filter is on", () => {
    const chats = [chat("on", at(0), { tags: ["shape:a"] }), chat("other", at(0), { tags: ["shape:b"] }), chat("none", at(0))];
    expect(sections(chats, ["shape:a"])).toEqual([["Today", ["on"]]]);
    expect(sections(chats, ["shape:a"], false)).toEqual([["Today", ["other", "on", "none"]]]);
  });

  it("shows every chat when nothing is selected, filter on or off", () => {
    const chats = [chat("a", at(0), { tags: ["shape:a"] }), chat("b", at(0))];
    expect(sections(chats, [], true)).toEqual(sections(chats, [], false));
    expect(sections(chats, [], true)[0]?.[1]).toHaveLength(2);
  });

  it("says a chat waits while it asks for approval or for an answer", () => {
    expect(chatWaits({ hasPendingApproval: true, hasPendingUserInput: false })).toBe(true);
    expect(chatWaits({ hasPendingApproval: false, hasPendingUserInput: true })).toBe(true);
    expect(chatWaits({ hasPendingApproval: false, hasPendingUserInput: false })).toBe(false);
  });
});

describe("chat age", () => {
  it("counts minutes and hours today, then says Yesterday, a weekday, or a date", () => {
    expect(chatAge(new Date(2026, 11, 3, 14, 59, 30).toISOString(), now)).toBe("now");
    expect(chatAge(new Date(2026, 11, 3, 14, 38).toISOString(), now)).toBe("22m");
    expect(chatAge(new Date(2026, 11, 3, 12, 0).toISOString(), now)).toBe("3h");
    expect(chatAge(new Date(2026, 11, 2, 9, 0).toISOString(), now)).toBe("Yesterday");
    expect(chatAge(new Date(2026, 10, 29, 9, 0).toISOString(), now)).toBe("Sun");
    expect(chatAge(new Date(2026, 10, 20, 9, 0).toISOString(), now)).toBe("Nov 20");
    expect(chatAge(new Date(2025, 10, 20, 9, 0).toISOString(), now)).toBe("Nov 20, 2025");
  });
});
