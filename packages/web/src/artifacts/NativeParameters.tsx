import type { PanelAgent } from "@unframed/contracts";
import { addParameterInstruction, applyParametersInstruction, defaultDialValues, mergeDialValues, normaliseDials, type ArtifactKind, type DialsAnnouncement } from "@unframed/domain";
import { useEffect, useRef, useState } from "react";
import { useCanvasDoc } from "../canvas/doc.ts";
import { sendToPanel, usePanelMessages } from "../native/panelBridge.ts";
import { useArtifactChat } from "./editor/Parameters.tsx";

const IDLE: PanelAgent = { state: "idle", by: null, chatId: null, error: null };

export const NativeParameters = ({
  shapeId,
  kind,
  title,
  announcement,
  saved,
  post,
  close,
}: {
  readonly shapeId: string;
  readonly kind: ArtifactKind;
  readonly title: string;
  readonly announcement: DialsAnnouncement | undefined;
  readonly saved: Readonly<Record<string, unknown>> | undefined;
  readonly post: (values: unknown) => void;
  readonly close: () => void;
}) => {
  const doc = useCanvasDoc();
  const chat = useArtifactChat(shapeId, "native", false);
  const [agent, setAgent] = useState<PanelAgent>(IDLE);
  const normalised = announcement === undefined ? undefined : normaliseDials(announcement.config, announcement.descriptions, announcement.conditions);
  const schema = normalised?.ok === true ? normalised.schema : undefined;
  const values = schema === undefined ? {} : mergeDialValues(schema, saved ?? null);
  const defaults = schema === undefined ? {} : defaultDialValues(schema);
  const live = useRef({ schema, values, close });
  live.current = { schema, values, close };

  const write = (next: Record<string, unknown>) => {
    const current = live.current.schema;
    if (current === undefined) return;
    const merged = mergeDialValues(current, next);
    post(merged);
    doc.update(shapeId, { dials: merged }, "tune parameters");
  };

  const ask = async (by: "add" | "apply", text: string) => {
    if (by === "apply" && kind === "component") return;
    setAgent({ state: "sending", by, chatId: null, error: null });
    const instruction =
      by === "add"
        ? addParameterInstruction({ wanted: text, kind, title })
        : applyParametersInstruction({ name: announcement?.name || "Parameters", kind: kind as "page" | "motion", title, values: live.current.values });
    const result = await chat.send(by, instruction, false);
    setAgent(result.sent ? { state: "sent", by, chatId: result.chatId ?? null, error: null } : { state: "failed", by, chatId: null, error: null });
  };

  useEffect(() => {
    if (chat.error !== undefined && chat.error.by !== "suggest") setAgent({ state: "failed", by: chat.error.by, chatId: null, error: chat.error.text });
  }, [chat.error]);

  usePanelMessages(true, (message) => {
    if (message.type === "dials.set" && message.shapeId === shapeId) write(message.values);
    else if (message.type === "dials.reset" && message.shapeId === shapeId) write(defaultDialValues(live.current.schema ?? {}));
    else if (message.type === "agent.send" && message.shapeId === shapeId) void ask(message.by, message.text);
    else if (message.type === "agent.openChat") chat.openChat(message.chatId);
    else if (message.type === "closed" && message.panel === "parameters") live.current.close();
  });

  const state = JSON.stringify([shapeId, kind, title, announcement?.name ?? "", schema ?? null, values, defaults, agent]);
  useEffect(() => {
    sendToPanel({
      type: "parameters",
      shapeId,
      kind,
      title,
      name: announcement?.name || "Parameters",
      schema: (schema as Record<string, unknown> | undefined) ?? null,
      values,
      changed: JSON.stringify(values) !== JSON.stringify(defaults),
      canApply: kind !== "component" && schema !== undefined,
      agent,
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [state]);

  useEffect(() => () => sendToPanel({ type: "close", panel: "parameters" }), []);

  return null;
};
