import { visibleChats } from "./railRules.ts";

export interface ListChat {
  readonly id: string;
  readonly title: string;
  readonly preview: string;
  readonly tags: ReadonlyArray<string>;
  readonly status: "running" | "failed" | "idle";
  readonly hasPendingApproval: boolean;
  readonly hasPendingUserInput: boolean;
  readonly createdAt: string;
  readonly updatedAt: string;
}

export type ChatListSection = "Active" | "Today" | "Yesterday" | "Previous 7 days" | "Older";

const SECTION_ORDER: ReadonlyArray<ChatListSection> = ["Active", "Today", "Yesterday", "Previous 7 days", "Older"];

const DAY = 24 * 60 * 60 * 1000;

const startOfDay = (time: Date): number => new Date(time.getFullYear(), time.getMonth(), time.getDate()).getTime();

export const chatWaits = (chat: Pick<ListChat, "hasPendingApproval" | "hasPendingUserInput">): boolean => chat.hasPendingApproval || chat.hasPendingUserInput;

const sectionOf = (chat: ListChat, now: Date): ChatListSection => {
  if (chat.status === "running" || chatWaits(chat)) return "Active";
  const today = startOfDay(now);
  const at = new Date(chat.updatedAt).getTime();
  if (at >= today) return "Today";
  if (at >= today - DAY) return "Yesterday";
  if (at >= today - 7 * DAY) return "Previous 7 days";
  return "Older";
};

const latestFirst = <C extends ListChat>(chats: ReadonlyArray<C>): C[] =>
  [...chats].sort((a, b) => (a.updatedAt < b.updatedAt ? 1 : a.updatedAt > b.updatedAt ? -1 : a.id < b.id ? 1 : -1));

/**
 * The chat list: the chats on the selection when the filter is on and something is
 * selected, else every chat; then the ones that run or wait for the person, then by the
 * day they last moved, latest first. Empty sections are left out.
 */
export const chatListSections = <C extends ListChat>(input: {
  readonly chats: ReadonlyArray<C>;
  readonly selected: ReadonlyArray<string>;
  readonly onSelection: boolean;
  readonly now: Date;
}): Array<{ readonly section: ChatListSection; readonly chats: C[] }> => {
  const shown = input.onSelection ? visibleChats(input.chats, input.selected) : [...input.chats];
  const grouped = new Map<ChatListSection, C[]>();
  for (const chat of latestFirst(shown)) {
    const section = sectionOf(chat, input.now);
    grouped.set(section, [...(grouped.get(section) ?? []), chat]);
  }
  return SECTION_ORDER.flatMap((section) => {
    const chats = grouped.get(section);
    return chats ? [{ section, chats }] : [];
  });
};

const WEEKDAY = new Intl.DateTimeFormat("en-US", { weekday: "short" });
const MONTH_DAY = new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric" });
const MONTH_DAY_YEAR = new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric", year: "numeric" });

/** When a chat last moved, as the list shows it: now, minutes, hours, then a weekday or a date. */
export const chatAge = (updatedAt: string, now: Date): string => {
  const at = new Date(updatedAt);
  const minutes = Math.floor((now.getTime() - at.getTime()) / 60_000);
  if (minutes < 1) return "now";
  if (minutes < 60) return `${minutes}m`;
  const today = startOfDay(now);
  if (at.getTime() >= today) return `${Math.floor(minutes / 60)}h`;
  if (at.getTime() >= today - DAY) return "Yesterday";
  if (at.getTime() >= today - 6 * DAY) return WEEKDAY.format(at);
  return (at.getFullYear() === now.getFullYear() ? MONTH_DAY : MONTH_DAY_YEAR).format(at);
};
