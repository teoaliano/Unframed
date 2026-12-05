export const ACTIVITY_FILE = "activity.jsonl";
export const ACTIVITY_ROTATED_FILE = "activity.1.jsonl";
export const ACTIVITY_MAX_BYTES = 4 * 1024 * 1024;
export const ACTIVITY_BATCH_MAX = 100;
export const REDACTED = "[redacted]";
export const OMITTED = "[omitted]";

const MAX_STRING = 500;
const MAX_ITEMS = 50;
const MAX_DEPTH = 5;

const SECRET_NAME = /(api[-_]?key|secret|token|passw(or)?d|authorization|cookie|credential)/i;
const CAMEL_KEY_NAME = /[a-z]Key$/;
const CONTENT_NAME = /^(prompt|prompts|text|message|messages|content|body|args|arguments|input|html|instruction)$/i;
const ENV_NAME = /^(env|environment)$/i;

const SECRET_PATTERNS: ReadonlyArray<[RegExp, string]> = [
  [/\b([A-Z][A-Z0-9_]*(?:KEY|TOKEN|SECRET|PASSWORD|PASSWD|PASS|PWD))=("[^"]*"|'[^']*'|\S+)/g, `$1=${REDACTED}`],
  [/\b(Bearer|Basic|Token)\s+[A-Za-z0-9._~+/=-]{6,}/g, `$1 ${REDACTED}`],
  [/eyJ[A-Za-z0-9_-]{6,}\.[A-Za-z0-9_-]{6,}\.[A-Za-z0-9_-]{6,}/g, REDACTED],
  [/\bsk[-_][A-Za-z0-9_-]{16,}/g, REDACTED],
  [/\bgh[pousr]_[A-Za-z0-9]{20,}/g, REDACTED],
  [/\bgithub_pat_[A-Za-z0-9_]{20,}/g, REDACTED],
  [/\bxox[abprs]-[A-Za-z0-9-]{10,}/g, REDACTED],
  [/\bAKIA[0-9A-Z]{16}\b/g, REDACTED],
  [/\bAIza[0-9A-Za-z_-]{30,}/g, REDACTED],
  [/\b[a-z]{2,6}_[A-Za-z0-9]{20,}\b/g, REDACTED],
  [/\b(?=[A-Za-z0-9_-]*[A-Z])(?=[A-Za-z0-9_-]*[a-z])(?=[A-Za-z0-9_-]*\d)[A-Za-z0-9_-]{32,}\b/g, REDACTED],
];

export const scrubText = (text: string): string => {
  let scrubbed = text;
  for (const [pattern, replacement] of SECRET_PATTERNS) scrubbed = scrubbed.replace(pattern, replacement);
  return scrubbed.length > MAX_STRING ? `${scrubbed.slice(0, MAX_STRING)}…` : scrubbed;
};

const redactValue = (value: unknown, depth: number): unknown => {
  if (typeof value === "string") return scrubText(value);
  if (value === null || typeof value === "number" || typeof value === "boolean") return value;
  if (value === undefined || typeof value === "function" || typeof value === "symbol") return undefined;
  if (typeof value === "bigint") return String(value);
  if (depth >= MAX_DEPTH) return OMITTED;
  if (Array.isArray(value)) return value.slice(0, MAX_ITEMS).map((item) => redactValue(item, depth + 1) ?? null);
  return redactFields(value as Record<string, unknown>, depth + 1);
};

const redactFields = (fields: Record<string, unknown>, depth: number): Record<string, unknown> => {
  const redacted: Record<string, unknown> = {};
  for (const [name, value] of Object.entries(fields)) {
    if (ENV_NAME.test(name) && typeof value === "object" && value !== null) redacted[name] = Object.keys(value).slice(0, MAX_ITEMS);
    else if (ENV_NAME.test(name) && typeof value === "string") redacted[name] = REDACTED;
    else if (CONTENT_NAME.test(name) && value !== undefined && value !== null) redacted[name] = OMITTED;
    else if ((SECRET_NAME.test(name) || CAMEL_KEY_NAME.test(name)) && (typeof value === "string" || (typeof value === "object" && value !== null))) redacted[name] = REDACTED;
    else {
      const next = redactValue(value, depth);
      if (next !== undefined) redacted[name] = next;
    }
  }
  return redacted;
};

export const redactActivity = (fields: Record<string, unknown>): Record<string, unknown> => redactFields(fields, 0);

const shown = (value: unknown): string => {
  if (typeof value === "string") return /^[^\s"=]+$/.test(value) ? value : JSON.stringify(value);
  if (value === null || typeof value === "number" || typeof value === "boolean") return String(value);
  return JSON.stringify(value);
};

export const activityLine = (event: Record<string, unknown>): string => {
  const { at, source, kind, project, ...rest } = event;
  const time = typeof at === "string" ? at.replace("T", " ").replace(/Z$/, "") : "?";
  const fields = Object.entries(rest)
    .map(([name, value]) => `${name}=${shown(value)}`)
    .join(" ");
  return `${time} ${String(source ?? "?").padEnd(6)} ${typeof project === "string" ? project : "-"}  ${String(kind ?? "?")}  ${fields}`.trimEnd();
};

const UNIT_MS: Record<string, number> = { s: 1000, m: 60_000, h: 3_600_000, d: 86_400_000 };

export const parseSince = (text: string): number | undefined => {
  const match = /^(\d+)([smhd])$/.exec(text.trim());
  return match === null ? undefined : Number(match[1]) * UNIT_MS[match[2]!]!;
};

export interface ActivityFilter {
  readonly project?: string | undefined;
  readonly kind?: string | undefined;
  readonly sinceMs?: number | undefined;
  readonly now: number;
}

export const matchesActivity = (event: Record<string, unknown>, filter: ActivityFilter): boolean => {
  if (filter.project !== undefined && event.project !== filter.project) return false;
  if (filter.kind !== undefined) {
    const kind = String(event.kind ?? "");
    if (kind !== filter.kind && !kind.startsWith(`${filter.kind}.`)) return false;
  }
  if (filter.sinceMs !== undefined) {
    const at = typeof event.at === "string" ? Date.parse(event.at) : Number.NaN;
    if (Number.isNaN(at) || filter.now - at > filter.sinceMs) return false;
  }
  return true;
};

export const lastLines = (text: string, count: number): string[] =>
  text
    .split("\n")
    .map((line) => line.trimEnd())
    .filter((line) => line !== "")
    .slice(-count);

export const changedFields = (before: object | null | undefined, after: object): string[] => {
  const was = (before ?? {}) as Record<string, unknown>;
  const now = after as Record<string, unknown>;
  return [...new Set([...Object.keys(was), ...Object.keys(now)])].filter((name) => JSON.stringify(was[name]) !== JSON.stringify(now[name]));
};
