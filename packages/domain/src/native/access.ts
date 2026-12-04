import { NATIVE_APP_ORIGIN } from "@unframed/contracts";
import { AGENT_DEFAULTS_KEY } from "../agent/agentDefaults.ts";
import type { GuardDecision } from "../loopbackGuard.ts";

export const nativeAddress = (machine: string, httpsPort = 443): string =>
  httpsPort === 443 ? `https://${machine}` : `https://${machine}:${httpsPort}`;

export const nativeHost = (machine: string, httpsPort = 443): string => (httpsPort === 443 ? machine : `${machine}:${httpsPort}`);

export const nativeGuard = (input: {
  readonly host?: string | undefined;
  readonly origin?: string | undefined;
  readonly machine: string;
  readonly httpsPort?: number;
  readonly origins?: ReadonlyArray<string>;
  readonly anyPort?: boolean;
}): GuardDecision => {
  const expected = nativeHost(input.machine, input.httpsPort).toLowerCase();
  const host = input.host?.trim().toLowerCase();
  const matches = host !== undefined && (host === expected || (input.anyPort === true && new RegExp(`^${input.machine.toLowerCase().replace(/\./g, "\\.")}:\\d+$`).test(host)));
  if (!matches) {
    return { allowed: false, status: 403, error: `Open Unframed at ${nativeAddress(input.machine, input.httpsPort)}.` };
  }
  const origins = input.origins ?? [NATIVE_APP_ORIGIN];
  if (input.origin !== undefined && !origins.includes(input.origin.trim().toLowerCase())) {
    return { allowed: false, status: 403, error: "Only the Unframed app may call this machine." };
  }
  return { allowed: true };
};

export const NATIVE_SUBSET: ReadonlyArray<string> = [
  "server.health",
  "projects.list",
  "recipe.read",
  "providers.getStatuses",
  "orchestration.dispatchCommand",
  "orchestration.subscribeShell",
  "orchestration.subscribeThread",
  "attachments.createUploadUrl",
  "native.items",
  "native.setDials",
  "native.applyDialsText",
  "native.pairStart",
  "native.devices",
  "native.revoke",
];

const SUBSET: ReadonlySet<string> = new Set(NATIVE_SUBSET);

const PAGE_REFUSED_METHODS: ReadonlySet<string> = new Set([
  "files.reveal",
  "files.path",
  "settings.pickFolder",
  "oauth.start",
  "oauth.cancel",
  "agentConnections.create",
  "agentConnections.revoke",
  "ipad.setAvailability",
  "ipad.pairStart",
  "ipad.revoke",
  "ipad.exportProfile",
]);

const PAGE_REFUSED_SETTINGS: ReadonlyArray<string> = ["claudePath", "codexPath", "claudeConfigDir", "ipadAccess", "ipadPort", "nativeAccess"];

const NATIVE_PREFERENCES: ReadonlyArray<string> = [AGENT_DEFAULTS_KEY];

const readsNativePreferences = (payload: unknown): boolean => {
  const keys = (payload as { keys?: unknown } | null | undefined)?.keys;
  return Array.isArray(keys) && keys.length > 0 && keys.every((key) => typeof key === "string" && NATIVE_PREFERENCES.includes(key));
};

export const allowedForNativeKey = (method: string, payload?: unknown): boolean =>
  SUBSET.has(method) || (method === "preferences.get" && readsNativePreferences(payload));

export const allowedForNativePage = (method: string, payload?: unknown): boolean => {
  if (PAGE_REFUSED_METHODS.has(method)) return false;
  if (method === "settings.update") {
    const patch = (payload ?? {}) as Record<string, unknown>;
    return !PAGE_REFUSED_SETTINGS.some((field) => field in patch);
  }
  return true;
};
