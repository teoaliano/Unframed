import type http from "node:http";

export const CLIENT_HEADER = "x-unframed-client";

export const DEVICE_ID_HEADER = "x-unframed-device";

export type DeviceScope = "ipad" | "native-key" | "native-page";

const DEVICE = Symbol.for("unframed/ipad/device");

type Tagged = http.IncomingMessage & { [DEVICE]?: { readonly id: string; readonly scope: DeviceScope } };

export const markDeviceRequest = (req: http.IncomingMessage, deviceId: string, scope: DeviceScope = "ipad"): void => {
  (req as Tagged)[DEVICE] = { id: deviceId, scope };
};

export const deviceOfRequest = (req: http.IncomingMessage): string | undefined => (req as Tagged)[DEVICE]?.id;

export const scopeOfRequest = (req: http.IncomingMessage): DeviceScope | undefined => (req as Tagged)[DEVICE]?.scope;
