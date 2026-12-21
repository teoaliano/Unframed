import * as Schema from "effect/Schema";

export const NATIVE_API_LEVEL = 1;

export const NATIVE_APP_ORIGIN = "unframed://app.unframed.design";

export const NATIVE_KEY_HEADER = "x-unframed-key";

export const NATIVE_KEY_PROTOCOL = "unframed-key.";

export const NATIVE_APP_HTTPS_PORT = 443;

export const NATIVE_PREVIEW_HTTPS_PORT = 8443;

export const NativeTailscale = Schema.Literals(["missing", "signed_out", "ready"]);
export type NativeTailscale = typeof NativeTailscale.Type;

export const NativeStatus = Schema.Struct({
  tailscale: NativeTailscale,
  machine: Schema.NullOr(Schema.String),
  listening: Schema.Boolean,
  funnel: Schema.Boolean,
  appPort: Schema.NullOr(Schema.Number),
  previewPort: Schema.NullOr(Schema.Number),
  serveError: Schema.NullOr(Schema.String),
});
export type NativeStatus = typeof NativeStatus.Type;

export const NativeDeviceKind = Schema.Literals(["iphone", "ipad"]);
export type NativeDeviceKind = typeof NativeDeviceKind.Type;

export const NativeDevice = Schema.Struct({
  id: Schema.String,
  name: Schema.String,
  kind: NativeDeviceKind,
  pairedAt: Schema.String,
  lastSeenAt: Schema.NullOr(Schema.String),
});
export type NativeDevice = typeof NativeDevice.Type;

export const NativePairStartAnswer = Schema.Struct({
  code: Schema.String,
  machine: Schema.String,
  expiresAt: Schema.String,
});

export const NativeDevicesAnswer = Schema.Struct({ devices: Schema.Array(NativeDevice) });

export const NativeRevoke = Schema.Struct({ id: Schema.String });

export const NativePairRequest = Schema.Struct({
  code: Schema.String,
  name: Schema.String,
  kind: NativeDeviceKind,
});

export const NativePairAnswer = Schema.Struct({ deviceId: Schema.String, key: Schema.String });

export const NativeHello = Schema.Struct({
  apiLevel: Schema.Number,
  machine: Schema.String,
  kind: Schema.Literals(["mac", "linux"]),
});
export type NativeHello = typeof NativeHello.Type;

export const NativeItemKind = Schema.Literals(["image", "video", "text", "page", "motion"]);
export type NativeItemKind = typeof NativeItemKind.Type;

export const NativeItem = Schema.Struct({
  id: Schema.String,
  kind: NativeItemKind,
  title: Schema.String,
  createdAt: Schema.NullOr(Schema.String),
  url: Schema.NullOr(Schema.String),
  still: Schema.NullOr(Schema.String),
  text: Schema.NullOr(Schema.String),
  dials: Schema.NullOr(Schema.Record(Schema.String, Schema.Unknown)),
  cost: Schema.NullOr(Schema.Number),
  chats: Schema.Array(Schema.String),
});
export type NativeItem = typeof NativeItem.Type;

export const NativeItemsRequest = Schema.Struct({ project: Schema.String });

export const NativeItemsAnswer = Schema.Struct({ project: Schema.String, items: Schema.Array(NativeItem) });
export type NativeItemsAnswer = typeof NativeItemsAnswer.Type;

export const NativeSetDials = Schema.Struct({
  project: Schema.String,
  shapeId: Schema.String,
  values: Schema.Record(Schema.String, Schema.Unknown),
});

export const NativeApplyDialsTextRequest = Schema.Struct({ project: Schema.String, shapeId: Schema.String, name: Schema.String });

export const NativeApplyDialsTextAnswer = Schema.Struct({ text: Schema.String });

export const NativePreviewBaseRequest = Schema.Struct({ project: Schema.String });

export const NativePreviewBaseAnswer = Schema.Struct({ base: Schema.NullOr(Schema.String) });
