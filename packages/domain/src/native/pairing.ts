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

const PAIR_PREFIX = "UNFRAMED-PAIR";

export const nativePairText = (machine: string, code: string): string => `${PAIR_PREFIX} ${machine} ${code}`;

export const readNativePairText = (text: string): { readonly machine: string; readonly code: string } | undefined => {
  const [prefix, machine, code, ...rest] = text.trim().split(/\s+/);
  if (prefix !== PAIR_PREFIX || machine === undefined || code === undefined || rest.length > 0 || !/^\d{6}$/.test(code)) return undefined;
  return { machine: machine.toLowerCase(), code };
};

export const nativeKindLabel = (kind: "iphone" | "ipad"): string => (kind === "ipad" ? "iPad" : "iPhone");
