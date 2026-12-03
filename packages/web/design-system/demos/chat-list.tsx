import type { ChatSummary } from "@unframed/contracts";
import { useMemo, useState } from "react";
import { Button } from "~/components/ui/button";
import type { ChatClient } from "~/agent/store.ts";
import { ChatList } from "~/agent/rail/ChatList.tsx";
import { Demos, Row, Section } from "../frame.tsx";

const chat = (id: string, title: string, overrides: Partial<ChatSummary> = {}): ChatSummary => ({
  id,
  title,
  titledBy: "user",
  preview: "",
  tags: [],
  provider: "claude",
  model: "claude-sonnet-5-5",
  status: "idle",
  hasPendingApproval: false,
  hasPendingUserInput: false,
  hasActionableProposedPlan: false,
  turnCount: 2,
  createdAt: "2026-10-16T09:00:00.000Z",
  updatedAt: "2026-10-16T09:00:00.000Z",
  ...overrides,
});

const ago = (hours: number) => new Date(Date.now() - hours * 3_600_000).toISOString();

const CHATS: ChatSummary[] = [
  chat("c1", "Hero copy for the landing", { updatedAt: ago(0.4), preview: "Three shorter headlines, one per audience." }),
  chat("c2", "Moodboard", { status: "running", updatedAt: ago(0.1), preview: "Nine images on a shared grid." }),
  chat("c3", "Layerize the skyline image into foreground, mid and sky plates for parallax", { hasPendingApproval: true, updatedAt: ago(1), tags: ["shape:a"] }),
  chat("c4", "Failed export", { status: "failed", updatedAt: ago(3), tags: ["shape:a"] }),
  chat("c5", "Logo variations", { updatedAt: ago(26), preview: "Four lockups, two with the wordmark stacked." }),
  chat("c6", "Notes on the pricing page", { updatedAt: ago(60) }),
  chat("c7", "Video intro", { updatedAt: ago(200) }),
  chat("c8", "", { updatedAt: ago(400), preview: "Write five taglines for the autumn campaign" }),
];

/**
 * The Agent panel's chat list (`agent/rail/ChatList.tsx`), at the sidebar panel's width. The
 * chat client is replaced by a local one that does nothing, so the rows and menus respond but
 * no chat is opened, renamed or deleted. "Finish the running chat" moves the spinner to a
 * check, as a turn ends.
 */
export default function ChatListDemo() {
  const [chats, setChats] = useState(CHATS);
  const [active, setActive] = useState<string | null>("c1");
  const client = useMemo(
    () =>
      ({
        dispatch: () => Promise.resolve({ sequence: 0 }),
        reportError: (error: unknown) => console.error(error),
      }) as unknown as ChatClient,
    [],
  );
  const finish = () =>
    setChats((current) => current.map((each) => (each.id === "c2" ? { ...each, status: "idle", turnCount: each.turnCount + 1 } : each)));
  const panel = "flex h-120 w-(--sidebar-panel-width) max-w-full flex-col overflow-hidden rounded-br-xl border-r border-b border-(--sidebar-border) bg-(--sidebar-surface) pt-2 font-sans";
  return (
    <Demos>
      <Section title="In the Agent panel">
        <Row label="every chat">
          <div className={panel}>
            <ChatList client={client} chats={chats} active={active} selected={[]} selectionLabel="the selected artifact" onOpen={setActive} onDelete={() => undefined} onNewChat={() => undefined} newChatDisabled={false} />
          </div>
        </Row>
        <Row label="on a selection">
          <div className={panel}>
            <ChatList client={client} chats={chats} active={active} selected={["shape:a"]} selectionLabel="the selected artifact" onOpen={setActive} onDelete={() => undefined} onNewChat={() => undefined} newChatDisabled={false} />
          </div>
        </Row>
        <Row label="empty">
          <div className={panel}>
            <ChatList client={client} chats={[]} active={null} selected={[]} selectionLabel="the selected artifact" onOpen={setActive} onDelete={() => undefined} onNewChat={() => undefined} newChatDisabled={false} />
          </div>
        </Row>
        <Row label="status">
          <Button variant="outline" size="sm" onClick={finish}>
            Finish the running chat
          </Button>
        </Row>
      </Section>
    </Demos>
  );
}
