import * as Schema from "effect/Schema";

export const NATIVE_BRIDGE_VERSION = 1;

export const NATIVE_PANEL_HANDLER = "unframedPanel";

export const NativeMarker = Schema.Struct({ app: Schema.Literal("unframed-native"), bridge: Schema.Number });
export type NativeMarker = typeof NativeMarker.Type;

const Choice = Schema.Struct({ id: Schema.String, label: Schema.String });

export const PanelProp = Schema.Struct({
  key: Schema.String,
  label: Schema.String,
  value: Schema.String,
  values: Schema.Array(Schema.String),
});

export const PanelTray = Schema.Struct({
  medium: Schema.String,
  media: Schema.Array(Choice),
  sources: Schema.String,
  instruction: Schema.String,
  placeholder: Schema.String,
  model: Schema.NullOr(Choice),
  models: Schema.Array(Choice),
  props: Schema.Array(PanelProp),
  finalPrompt: Schema.String,
  cost: Schema.NullOr(Schema.String),
  warnings: Schema.Array(Schema.String),
  blockers: Schema.Array(Schema.String),
  failure: Schema.NullOr(Schema.String),
  sendLabel: Schema.String,
  sending: Schema.Boolean,
  canGenerate: Schema.Boolean,
});
export type PanelTray = typeof PanelTray.Type;

export const PanelAgent = Schema.Struct({
  state: Schema.Literals(["idle", "sending", "sent", "failed"]),
  by: Schema.NullOr(Schema.Literals(["add", "apply"])),
  chatId: Schema.NullOr(Schema.String),
  error: Schema.NullOr(Schema.String),
});
export type PanelAgent = typeof PanelAgent.Type;

export const CanvasToPanel = Schema.Union([
  Schema.Struct({
    type: Schema.Literal("parameters"),
    shapeId: Schema.String,
    kind: Schema.String,
    title: Schema.String,
    name: Schema.String,
    schema: Schema.NullOr(Schema.Record(Schema.String, Schema.Unknown)),
    values: Schema.Record(Schema.String, Schema.Unknown),
    changed: Schema.Boolean,
    canApply: Schema.Boolean,
    agent: PanelAgent,
  }),
  Schema.Struct({ type: Schema.Literal("generate"), tray: PanelTray }),
  Schema.Struct({ type: Schema.Literal("close"), panel: Schema.Literals(["parameters", "generate"]) }),
]);
export type CanvasToPanel = typeof CanvasToPanel.Type;

export const PanelToCanvas = Schema.Union([
  Schema.Struct({ type: Schema.Literal("dials.set"), shapeId: Schema.String, values: Schema.Record(Schema.String, Schema.Unknown) }),
  Schema.Struct({ type: Schema.Literal("dials.reset"), shapeId: Schema.String }),
  Schema.Struct({ type: Schema.Literal("agent.send"), shapeId: Schema.String, by: Schema.Literals(["add", "apply"]), text: Schema.String }),
  Schema.Struct({ type: Schema.Literal("agent.openChat"), chatId: Schema.String }),
  Schema.Struct({ type: Schema.Literal("generate.medium"), medium: Schema.String }),
  Schema.Struct({ type: Schema.Literal("generate.instruction"), text: Schema.String }),
  Schema.Struct({ type: Schema.Literal("generate.model"), id: Schema.String }),
  Schema.Struct({ type: Schema.Literal("generate.prop"), key: Schema.String, value: Schema.String }),
  Schema.Struct({ type: Schema.Literal("generate.press") }),
  Schema.Struct({ type: Schema.Literal("closed"), panel: Schema.Literals(["parameters", "generate"]) }),
]);
export type PanelToCanvas = typeof PanelToCanvas.Type;
