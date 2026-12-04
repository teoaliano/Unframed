import type { PairingOutcome } from "../ipad/pairing.ts";

export const nativePairingMessage = (reason: Exclude<PairingOutcome, { readonly ok: true }>["reason"], machine: string): string =>
  reason === "locked"
    ? `This code is locked. Start pairing again on ${machine}.`
    : reason === "expired"
      ? `This code has expired. Start pairing again on ${machine}.`
      : "That code is not right.";

export const NATIVE_KEY_PATTERN = /^[0-9a-f]{64}$/;

export const NATIVE_PAIR_FIRST = "Pair this device in Unframed's Settings first.";

export const NATIVE_DEVICE_NAME_MAX = 60;

export const nativeDeviceName = (name: string, kind: "iphone" | "ipad"): string => {
  const cleaned = name.replace(/[\u0000-\u001f\u007f]/g, "").trim().slice(0, NATIVE_DEVICE_NAME_MAX);
  return cleaned === "" ? (kind === "ipad" ? "iPad" : "iPhone") : cleaned;
};
