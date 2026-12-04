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
