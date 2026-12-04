import type { CanvasToPanel, NativeItemsAnswer, PanelToCanvas } from "@unframed/contracts";
import { implementPlanText, implementPlanTitle } from "../agent/planRules.ts";

const PLAN = "  # Landing page\n\n- One hero, one gallery.\n";

const canvas = (value: CanvasToPanel): CanvasToPanel => value;
const panel = (value: PanelToCanvas): PanelToCanvas => value;
const items = (value: NativeItemsAnswer): NativeItemsAnswer => value;

export const NATIVE_EXAMPLES: Readonly<Record<string, unknown>> = {
  "canvas-parameters.json": canvas({
    type: "parameters",
    shapeId: "shape:card",
    kind: "page",
    title: "Card",
    name: "Look",
    schema: {
      size: { kind: "range", value: 12, min: 8, max: 40 },
      accent: { kind: "color", value: "#a78bfa" },
      layout: { kind: "folder", of: { dense: { kind: "boolean", value: false }, style: { kind: "select", value: "soft", options: ["soft", "sharp"] } } },
    },
    values: { size: 20, accent: "#a78bfa", layout: { dense: true, style: "sharp" } },
    changed: true,
    canApply: true,
    agent: { state: "sent", by: "add", chatId: "chat-card", error: null },
  }),
  "canvas-generate.json": canvas({
    type: "generate",
    tray: {
      medium: "image",
      media: [
        { id: "image", label: "image" },
        { id: "video", label: "video" },
      ],
      sources: "2 sources",
      instruction: "make it blue",
      placeholder: "What should this make?",
      model: { id: "openai/gpt-image-2", label: "GPT Image 2" },
      models: [{ id: "openai/gpt-image-2", label: "GPT Image 2" }],
      props: [{ key: "size", label: "Size", value: "1024x1024", values: ["1024x1024", "1536x1024"] }],
      finalPrompt: "A lone red fox\n\nmake it blue",
      cost: "$0.04",
      warnings: ["One reference is too large and was shrunk."],
      blockers: [],
      failure: null,
      sendLabel: "Generate",
      sending: false,
      canGenerate: true,
    },
  }),
  "canvas-close.json": canvas({ type: "close", panel: "generate" }),
  "panel-dials-set.json": panel({ type: "dials.set", shapeId: "shape:card", values: { size: 30 } }),
  "panel-dials-reset.json": panel({ type: "dials.reset", shapeId: "shape:card" }),
  "panel-agent-send.json": panel({ type: "agent.send", shapeId: "shape:card", by: "add", text: "the title size" }),
  "panel-agent-open-chat.json": panel({ type: "agent.openChat", chatId: "chat-card" }),
  "panel-generate-medium.json": panel({ type: "generate.medium", medium: "video" }),
  "panel-generate-instruction.json": panel({ type: "generate.instruction", text: "make it blue" }),
  "panel-generate-model.json": panel({ type: "generate.model", id: "openai/gpt-image-2" }),
  "panel-generate-prop.json": panel({ type: "generate.prop", key: "size", value: "1536x1024" }),
  "panel-generate-press.json": panel({ type: "generate.press" }),
  "panel-closed.json": panel({ type: "closed", panel: "parameters" }),
  "items.json": items({
    project: "board",
    items: [
      { id: "shape:card", kind: "page", title: "Card", createdAt: "2026-12-04T10:00:00.000Z", url: "https://studio.ts.net:8443/t/tok/p/board/card.html", still: "/api/file/board/card.html?t=tok&snapshot=480x320&mode=none&kit=none&v=1", text: null, dials: { size: 20 }, cost: null, chats: ["chat-card"] },
      { id: "shape:fox", kind: "image", title: "fox.png", createdAt: "2026-12-03T09:00:00.000Z", url: "/api/file/board/fox.png?t=tok", still: null, text: null, dials: null, cost: 0.04, chats: [] },
      { id: "shape:haiku", kind: "text", title: "A haiku", createdAt: null, url: null, still: null, text: "A haiku\nabout foxes", dials: null, cost: 0.001, chats: [] },
    ],
  }),
  "plan-implement.json": {
    plan: PLAN,
    text: implementPlanText(PLAN),
    title: implementPlanTitle(PLAN),
    untitled: implementPlanTitle("- just steps"),
  },
};
