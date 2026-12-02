import type { ChatAttachment, ElementChip, ModelSelection } from "@unframed/contracts";
import { agentSelectionOf, type InteractionMode, type RuntimeMode } from "@unframed/domain";
import { withAgentDefaults } from "./providers.ts";
import { newId, type ChatClient } from "./store.ts";

interface Outgoing {
  readonly text: string;
  readonly selection: ReadonlyArray<string>;
  readonly attachments: ReadonlyArray<ChatAttachment>;
  readonly elements?: ReadonlyArray<ElementChip>;
}

interface NewChat {
  readonly modelSelection: ModelSelection;
  readonly runtimeMode: RuntimeMode;
  readonly interactionMode: InteractionMode;
  readonly tags: ReadonlyArray<string>;
  readonly title?: string;
}

export { messageOf } from "./store.ts";

export const createChat = async (client: ChatClient, requested: NewChat, preview = ""): Promise<string> => {
  const chat = { ...requested, modelSelection: withAgentDefaults(client.providers, requested.modelSelection, client.agentDefaults) };
  const threadId = newId("chat");
  const now = new Date().toISOString();
  client.expectChat({
    id: threadId,
    title: chat.title ?? "",
    titledBy: null,
    preview: preview.slice(0, 80),
    tags: [...chat.tags],
    provider: chat.modelSelection.provider,
    model: chat.modelSelection.model,
    status: "idle",
    hasPendingApproval: false,
    hasPendingUserInput: false,
    hasActionableProposedPlan: false,
    turnCount: 0,
    createdAt: now,
    updatedAt: now,
  });
  client.setUi({ chosen: threadId, pinned: null });
  try {
    await client.dispatch({
      type: "thread.create",
      threadId,
      modelSelection: chat.modelSelection,
      runtimeMode: chat.runtimeMode,
      interactionMode: chat.interactionMode,
      tags: [...chat.tags],
      createdAt: now,
    });
    if (chat.title !== undefined && chat.title !== "") await client.dispatch({ type: "thread.meta.update", threadId, title: chat.title });
  } catch (error) {
    client.forgetChat(threadId);
    throw error;
  }
  client.created(threadId);
  return threadId;
};

const settleSelection = async (client: ChatClient, threadId: string): Promise<void> => {
  const stored = client.thread(threadId)?.modelSelection;
  const current = stored === undefined ? undefined : agentSelectionOf(stored);
  if (current === undefined) return;
  const settled = withAgentDefaults(client.providers, current, client.agentDefaults);
  if (settled.model === current.model && settled.traits.effort === current.traits.effort) return;
  await client.dispatch({ type: "thread.meta.update", threadId, modelSelection: settled });
};

export const sendMessage = async (
  client: ChatClient,
  threadId: string,
  message: Outgoing,
  options: { readonly steer?: boolean; readonly sourceProposedPlan?: { threadId: string; planId: string } } = {},
): Promise<void> => {
  const messageId = newId("message");
  const now = new Date().toISOString();
  const elements = message.elements ?? [];
  if (!options.steer) await settleSelection(client, threadId);
  client.addOptimistic(threadId, {
    id: messageId,
    role: "user",
    text: message.text,
    turnId: null,
    streaming: false,
    createdAt: now,
    updatedAt: now,
    ...(message.attachments.length > 0 ? { attachments: message.attachments } : {}),
    ...(message.selection.length > 0 || elements.length > 0 ? { context: { selection: message.selection, ...(elements.length > 0 ? { elements } : {}) } } : {}),
  });
  try {
    await client.dispatch({
      type: "thread.turn.start",
      threadId,
      message: {
        messageId,
        text: message.text,
        attachments: message.attachments.map((attachment) => ({ id: attachment.id, name: attachment.name })),
        ...(message.selection.length > 0 || elements.length > 0 ? { context: { selection: [...message.selection], ...(elements.length > 0 ? { elements: [...elements] } : {}) } } : {}),
      },
      ...(options.steer ? { steer: true } : {}),
      ...(options.sourceProposedPlan ? { sourceProposedPlan: options.sourceProposedPlan } : {}),
      createdAt: now,
    });
  } catch (error) {
    client.dropOptimistic(threadId, messageId);
    throw error;
  }
};
