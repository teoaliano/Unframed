import { REDACTED } from "./activity.ts";

export const MOCKS_RECORD_PATH = "/__unframed/mocks/record";
export const RECORDED_MOCK_FILE = "recorded.mock.js";
export const RECORD_BODY_CHARS = 1_000_000;
export const RECORDED_ANSWER_CHARS = 100_000;
export const RECORD_KEEP = 200;
export const RECORD_TOTAL_CHARS = 16_000_000;
export const MOCKS_LOG_BYTES = 256_000;
export const MOCKS_RECORD_BYTES = 8_000_000;
export const RECORD_STREAM_WAIT_MS = 10_000;
export const RECORD_OTHER_ORIGINS_LISTED = 20;
export const RECORD_OTHER_ORIGINS_COUNTED = 1000;

export interface RecordSettings {
  readonly origins: ReadonlyArray<string>;
  readonly file: string;
}

export interface RecordedExchange {
  readonly method: string;
  readonly url: string;
  readonly status: number;
  readonly headers: Readonly<Record<string, string>>;
  readonly body: string | null;
  readonly left?: "size" | "type" | "stream";
}

export interface RecordedBatch {
  readonly kept: ReadonlyArray<RecordedExchange>;
  readonly otherOrigins: ReadonlyArray<string>;
}

export interface LeftOut {
  readonly method: string;
  readonly url: string;
  readonly reason: string;
}

export interface RecordedMockFile {
  readonly source: string;
  readonly handlers: ReadonlyArray<{ readonly method: string; readonly pattern: string }>;
  readonly collections: ReadonlyArray<string>;
  readonly responses: number;
  readonly left: ReadonlyArray<LeftOut>;
}

const RECORDED_METHODS = ["GET", "POST", "PUT", "PATCH", "DELETE"];
const KEPT_HEADERS = new Set(["content-type", "content-language", "content-range", "link", "location", "retry-after"]);
const NOISE_HEADERS = new Set(["x-powered-by", "x-request-id", "x-frame-options", "x-content-type-options", "x-xss-protection", "x-dns-prefetch-control", "x-download-options", "x-permitted-cross-domain-policies"]);

export function credentialHeader(name: string): boolean {
  const lower = String(name).toLowerCase();
  return ["authorization", "proxy-authorization", "cookie", "set-cookie", "set-cookie2", "www-authenticate", "proxy-authenticate"].indexOf(lower) !== -1 || /token|secret|key|auth|session|csrf|xsrf|password|signature|credential/i.test(lower);
}

export const keptHeaders = (headers: unknown): Readonly<Record<string, string>> => {
  if (typeof headers !== "object" || headers === null) return {};
  const kept: Record<string, string> = {};
  for (const [name, value] of Object.entries(headers as Record<string, unknown>)) {
    const lower = name.toLowerCase();
    if (typeof value !== "string" || credentialHeader(lower) || NOISE_HEADERS.has(lower)) continue;
    if (KEPT_HEADERS.has(lower) || lower.startsWith("x-")) kept[lower] = value.slice(0, 2000);
  }
  return kept;
};

const credentialKey = (key: string): boolean => /(password|passwd|secret|token|apikey|accesskey|privatekey|authorization|cookie|sessionid|jwt)$/.test(key.toLowerCase().replace(/[-_\s]/g, ""));

const JWT = /eyJ[A-Za-z0-9_-]{4,}\.[A-Za-z0-9_-]{4,}\.[A-Za-z0-9_-]+/g;

export const redactedText = (text: string): string => text.replace(JWT, REDACTED);

export const redactedJson = (value: unknown): unknown => {
  if (typeof value === "string") return redactedText(value);
  if (Array.isArray(value)) return value.map(redactedJson);
  if (typeof value !== "object" || value === null) return value;
  const out: Record<string, unknown> = {};
  for (const [key, inner] of Object.entries(value as Record<string, unknown>)) out[key] = credentialKey(key) && inner !== null && typeof inner !== "object" ? REDACTED : redactedJson(inner);
  return out;
};

const withoutCredentialParams = (url: URL): string => {
  const kept = [...url.searchParams.entries()].filter(([name]) => !credentialHeader(name) && !credentialKey(name));
  if (kept.length === [...url.searchParams.keys()].length) return url.search;
  const search = new URLSearchParams(kept).toString();
  return search === "" ? "" : `?${search}`;
};

export const recordOrigins = (value: unknown): ReadonlyArray<string> | { readonly error: string } => {
  if (value === undefined || value === null) return [];
  if (!Array.isArray(value)) return { error: "origins is a list of origins, such as [\"https://api.example.com\"]" };
  const origins: string[] = [];
  for (const raw of value) {
    let parsed: URL;
    try {
      parsed = new URL(String(raw));
    } catch {
      return { error: `${String(raw)} is not an origin, such as https://api.example.com` };
    }
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return { error: `${String(raw)} is not an http or https origin` };
    if (!origins.includes(parsed.origin)) origins.push(parsed.origin);
  }
  return origins;
};

export const recordFileName = (value: unknown): string | { readonly error: string } => {
  if (value === undefined || value === null || value === "") return RECORDED_MOCK_FILE;
  const name = String(value).trim().replace(/^\.unframed\/mocks\//, "");
  return /^[A-Za-z0-9][A-Za-z0-9._-]*\.mock\.js$/.test(name) ? name : { error: "file is a .mock.js name in .unframed/mocks/, such as recorded.mock.js" };
};

export const recordConfig = (settings: RecordSettings) => ({ origins: settings.origins, skip: settings.file, cap: RECORD_BODY_CHARS, wait: RECORD_STREAM_WAIT_MS });

export const recordPrefix = (settings: RecordSettings): string => `window.__unframedRecord = ${JSON.stringify(recordConfig(settings))};\n`;

export const recordedExchanges = (value: unknown, where: { readonly pageOrigin: string; readonly origins: ReadonlyArray<string> }): RecordedBatch => {
  const kept: RecordedExchange[] = [];
  const otherOrigins = new Set<string>();
  if (!Array.isArray(value)) return { kept, otherOrigins: [] };
  for (const raw of value.slice(0, RECORD_KEEP)) {
    if (typeof raw !== "object" || raw === null) continue;
    const entry = raw as Record<string, unknown>;
    if (typeof entry.method !== "string" || typeof entry.url !== "string") continue;
    const method = entry.method.toUpperCase();
    if (!RECORDED_METHODS.includes(method)) continue;
    let url: URL;
    try {
      url = new URL(entry.url, where.pageOrigin);
    } catch {
      continue;
    }
    if (url.protocol !== "http:" && url.protocol !== "https:") continue;
    const local = url.origin === where.pageOrigin;
    if (local && url.pathname.startsWith("/__unframed/")) continue;
    if (!local && !where.origins.includes(url.origin)) {
      otherOrigins.add(url.origin);
      continue;
    }
    if (entry.other === true) continue;
    const status = typeof entry.status === "number" && Number.isInteger(entry.status) && entry.status >= 200 && entry.status <= 599 ? entry.status : undefined;
    if (status === undefined) continue;
    const path = `${local ? "" : url.origin}${url.pathname}${withoutCredentialParams(url)}`;
    const left = entry.left === "size" || entry.left === "type" || entry.left === "stream" ? entry.left : typeof entry.body === "string" && entry.body.length > RECORD_BODY_CHARS ? "size" : undefined;
    const body = left === undefined && typeof entry.body === "string" ? entry.body : null;
    kept.push({ method, url: path, status, headers: keptHeaders(entry.headers), body, ...(left === undefined ? {} : { left }) });
  }
  return { kept, otherOrigins: [...otherOrigins] };
};

export const otherOriginsAdded = (held: ReadonlyArray<string>, added: ReadonlyArray<string>): ReadonlyArray<string> => {
  const known = new Set(held);
  const next = [...held];
  for (const origin of added) {
    if (next.length >= RECORD_OTHER_ORIGINS_COUNTED) break;
    if (known.has(origin)) continue;
    known.add(origin);
    next.push(origin);
  }
  return next.length === held.length ? held : next;
};

export const otherOriginsListed = (held: ReadonlyArray<string>): { readonly otherOrigins: ReadonlyArray<string>; readonly otherOriginsMore: number } => ({
  otherOrigins: held.slice(0, RECORD_OTHER_ORIGINS_LISTED),
  otherOriginsMore: Math.max(0, held.length - RECORD_OTHER_ORIGINS_LISTED),
});

const sizeOf = (exchange: RecordedExchange): number => exchange.url.length + (exchange.body?.length ?? 0);

export const recordingKept = (held: ReadonlyArray<RecordedExchange>, added: ReadonlyArray<RecordedExchange>): { readonly exchanges: ReadonlyArray<RecordedExchange>; readonly full: boolean } => {
  const exchanges = [...held];
  let total = exchanges.reduce((sum, exchange) => sum + sizeOf(exchange), 0);
  let full = false;
  for (const exchange of added) {
    const same = exchanges.findIndex((earlier) => earlier.method === exchange.method && earlier.url === exchange.url);
    const freed = same === -1 ? 0 : sizeOf(exchanges[same]!);
    if ((same === -1 && exchanges.length >= RECORD_KEEP) || total - freed + sizeOf(exchange) > RECORD_TOTAL_CHARS) {
      full = true;
      continue;
    }
    if (same !== -1) exchanges.splice(same, 1);
    total += sizeOf(exchange) - freed;
    exchanges.push(exchange);
  }
  return { exchanges, full };
};

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const dynamicSegment = (segment: string): boolean => {
  let decoded = segment;
  try {
    decoded = decodeURIComponent(segment);
  } catch {
    decoded = segment;
  }
  return /^\d+$/.test(decoded) || UUID.test(decoded) || /^[0-9a-f]{12,}$/i.test(decoded) || (decoded.length >= 16 && /\d/.test(decoded) && /^[A-Za-z0-9_-]+$/.test(decoded));
};

const identifier = (words: string, fallback: string): string => {
  const parts = words.split(/[^A-Za-z0-9]+/).filter((part) => part !== "");
  const joined = parts.map((part, at) => (at === 0 ? part.charAt(0).toLowerCase() + part.slice(1) : part.charAt(0).toUpperCase() + part.slice(1))).join("");
  const name = /^[A-Za-z_]/.test(joined) ? joined : joined === "" ? fallback : `_${joined}`;
  return RESERVED.has(name) ? `${name}Rows` : name;
};

const RESERVED = new Set(["http", "ws", "data", "switches", "reply", "pick", "params", "body", "url", "query", "method", "headers", "unframed", "window", "document", "break", "case", "catch", "class", "const", "continue", "debugger", "default", "delete", "do", "else", "export", "extends", "finally", "for", "function", "if", "import", "in", "instanceof", "new", "return", "super", "switch", "this", "throw", "try", "typeof", "var", "void", "while", "with", "yield", "let", "static", "enum", "await", "null", "true", "false"]);

interface Parsed {
  readonly origin: string;
  readonly segments: ReadonlyArray<string>;
  readonly key: string;
}

const parsedUrl = (url: string): Parsed => {
  const at = url.charAt(0) === "/" ? new URL(url, "http://page.invalid") : new URL(url);
  const origin = url.charAt(0) === "/" ? "" : at.origin;
  return { origin, segments: at.pathname.split("/").slice(1), key: `${origin}${at.pathname}${at.search}` };
};

const patternOf = (parsed: Parsed): { readonly pattern: string; readonly params: ReadonlyArray<string> } => {
  const dynamic = parsed.segments.map(dynamicSegment);
  const last = dynamic.lastIndexOf(true);
  const params: string[] = [];
  const parts = parsed.segments.map((segment, at) => {
    if (!dynamic[at]) return segment;
    const before = at > 0 && !dynamic[at - 1] ? parsed.segments[at - 1]! : "";
    let name = at === last ? "id" : identifier(`${before.replace(/s$/, "")} id`, "id");
    while (params.includes(name)) name = `${name}2`;
    params.push(name);
    return `:${name}`;
  });
  return { pattern: `${parsed.origin}/${parts.join("/")}`, params };
};

interface Answer {
  readonly status: number;
  readonly body?: unknown;
  readonly headers?: Readonly<Record<string, string>>;
}

const isJson = (headers: Readonly<Record<string, string>>): boolean => /json/i.test(headers["content-type"] ?? "");

const answerOf = (exchange: RecordedExchange): Answer => {
  const headers = { ...exchange.headers };
  const text = exchange.body ?? "";
  let body: unknown = text === "" ? undefined : redactedText(text);
  if (text !== "" && isJson(headers)) {
    try {
      const parsed = redactedJson(JSON.parse(text));
      body = typeof parsed === "string" || parsed === null ? JSON.stringify(parsed) : parsed;
    } catch {
      body = redactedText(text);
    }
  }
  if (typeof body !== "string" && headers["content-type"] !== undefined && /^application\/json(;\s*charset=utf-8)?$/i.test(headers["content-type"])) delete headers["content-type"];
  return { status: exchange.status, ...(body === undefined ? {} : { body }), ...(Object.keys(headers).length === 0 ? {} : { headers }) };
};

const answerChars = (answer: Answer): number => JSON.stringify(answer).length;

const rowsWithId = (value: unknown): value is ReadonlyArray<Record<string, unknown>> =>
  Array.isArray(value) && value.length > 0 && value.every((row) => typeof row === "object" && row !== null && !Array.isArray(row) && (typeof (row as Record<string, unknown>).id === "string" || typeof (row as Record<string, unknown>).id === "number"));

interface ListShape {
  readonly rows: ReadonlyArray<Record<string, unknown>>;
  readonly key: string | undefined;
  readonly rest: Readonly<Record<string, unknown>>;
}

const listOf = (body: unknown): ListShape | undefined => {
  if (rowsWithId(body)) return { rows: body, key: undefined, rest: {} };
  if (typeof body !== "object" || body === null || Array.isArray(body)) return undefined;
  const entries = Object.entries(body as Record<string, unknown>);
  const lists = entries.filter(([, value]) => rowsWithId(value));
  if (lists.length !== 1) return undefined;
  const [key, rows] = lists[0]!;
  return { rows: rows as ReadonlyArray<Record<string, unknown>>, key, rest: Object.fromEntries(entries.filter(([name]) => name !== key)) };
};

const trimmedRows = (rows: ReadonlyArray<unknown>, budget: number): ReadonlyArray<unknown> => {
  const kept: unknown[] = [];
  let used = 2;
  for (const row of rows) {
    const size = JSON.stringify(row).length + 1;
    if (used + size > budget) break;
    kept.push(row);
    used += size;
  }
  return kept;
};

const capped = (answer: Answer): { readonly answer: Answer; readonly trimmed: boolean } | undefined => {
  if (answerChars(answer) <= RECORDED_ANSWER_CHARS) return { answer, trimmed: false };
  const list = listOf(answer.body);
  if (list === undefined && !Array.isArray(answer.body)) return undefined;
  const overhead = answerChars({ ...answer, body: list === undefined ? [] : list.key === undefined ? [] : { ...list.rest, [list.key]: [] } });
  const source = list === undefined ? (answer.body as ReadonlyArray<unknown>) : list.rows;
  const rows = trimmedRows(source, RECORDED_ANSWER_CHARS - overhead);
  if (rows.length === 0) return undefined;
  const body = list === undefined || list.key === undefined ? rows : { ...list.rest, [list.key]: rows };
  return { answer: { ...answer, body }, trimmed: true };
};

interface Group {
  readonly method: string;
  readonly pattern: string;
  readonly origin: string;
  readonly params: ReadonlyArray<string>;
  readonly answers: Map<string, { readonly answer: Answer; readonly url: string }>;
}

const literal = (value: unknown): string => JSON.stringify(value);

const SIZE_REASON = `the response is over the ${RECORDED_ANSWER_CHARS / 1000} KB a recorded response may be`;
const STREAM_REASON = "the response is a stream that does not end, which a mock file does not replay";
const FILE_REASON = "the mock file would be over the size a mock file may be";
const LEFT_REASON: Record<NonNullable<RecordedExchange["left"]>, string> = {
  type: "the response is not text or JSON",
  stream: STREAM_REASON,
  size: SIZE_REASON,
};

export const recordedMockFile = (exchanges: ReadonlyArray<RecordedExchange>, options: { readonly maxBytes: number }): RecordedMockFile => {
  const left: LeftOut[] = [];
  const usable: Array<{ readonly exchange: RecordedExchange; readonly answer: Answer }> = [];
  for (const exchange of exchanges) {
    if (exchange.left !== undefined) {
      left.push({ method: exchange.method, url: exchange.url, reason: LEFT_REASON[exchange.left] });
      continue;
    }
    const fitted = capped(answerOf(exchange));
    if (fitted === undefined) {
      left.push({ method: exchange.method, url: exchange.url, reason: SIZE_REASON });
      continue;
    }
    if (fitted.trimmed) left.push({ method: exchange.method, url: exchange.url, reason: `${SIZE_REASON}, so only the first rows of its list are kept` });
    usable.push({ exchange, answer: fitted.answer });
  }
  const encoder = new TextEncoder();
  const largestFirst = usable.map((entry, at) => ({ at, size: encoder.encode(JSON.stringify(entry.answer)).length })).sort((a, b) => b.size - a.size);
  const dropped = new Set<number>();
  let next = 0;
  for (;;) {
    const built = buildFile(usable.filter((_, at) => !dropped.has(at)));
    const over = encoder.encode(built.source).length - options.maxBytes;
    if (over <= 0 || next === largestFirst.length) {
      const fileLeft = [...dropped].map((at) => ({ method: usable[at]!.exchange.method, url: usable[at]!.exchange.url, reason: FILE_REASON }));
      return { ...built, left: [...left, ...fileLeft] };
    }
    for (let freed = 0; next < largestFirst.length && freed < over; next++) {
      dropped.add(largestFirst[next]!.at);
      freed += largestFirst[next]!.size;
    }
  }
};

const buildFile = (usable: ReadonlyArray<{ readonly exchange: RecordedExchange; readonly answer: Answer }>): Omit<RecordedMockFile, "left"> => {
  const groups = new Map<string, Group>();
  for (const { exchange, answer } of usable) {
    const parsed = parsedUrl(exchange.url);
    const { pattern, params } = patternOf(parsed);
    const id = `${exchange.method} ${pattern}`;
    let group = groups.get(id);
    if (group === undefined) {
      group = { method: exchange.method, pattern, origin: parsed.origin, params, answers: new Map() };
      groups.set(id, group);
    }
    group.answers.delete(parsed.key);
    group.answers.set(parsed.key, { answer, url: exchange.url });
  }
  const collections = new Map<string, { readonly name: string; readonly rows: Array<Record<string, unknown>>; readonly key: string | undefined; readonly rest: Readonly<Record<string, unknown>>; readonly status: number; readonly headers: Readonly<Record<string, string>> | undefined }>();
  const taken = new Set<string>();
  for (const group of groups.values()) {
    if (group.method !== "GET" || group.params.length > 0) continue;
    const last = [...group.answers.values()].pop()!.answer;
    if (last.status < 200 || last.status >= 300) continue;
    const list = listOf(last.body);
    if (list === undefined) continue;
    const segments = group.pattern.slice(group.origin.length).split("/").filter((segment) => segment !== "");
    let name = identifier(segments[segments.length - 1] ?? "rows", "rows");
    while (taken.has(name)) name = `${name}2`;
    taken.add(name);
    collections.set(group.pattern, { name, rows: list.rows.map((row) => ({ ...row })), key: list.key, rest: list.rest, status: last.status, headers: last.headers });
  }
  const detailOf = (group: Group) => (group.params.length > 0 && group.pattern.endsWith("/:id") ? collections.get(group.pattern.slice(0, -"/:id".length)) : undefined);
  for (const group of groups.values()) {
    const collection = detailOf(group);
    if (collection === undefined || group.method !== "GET" || group.params.length !== 1) continue;
    for (const { answer } of group.answers.values()) {
      const body = answer.body;
      if (answer.status < 200 || answer.status >= 300 || typeof body !== "object" || body === null || Array.isArray(body)) continue;
      const row = body as Record<string, unknown>;
      if (typeof row.id !== "string" && typeof row.id !== "number") continue;
      const at = collection.rows.findIndex((held) => String(held.id) === String(row.id));
      if (at === -1) collection.rows.push({ ...row });
      else collection.rows[at] = { ...collection.rows[at], ...row };
    }
  }
  const ordered = [...groups.values()].sort((a, b) => a.params.length - b.params.length);
  const lines: string[] = [];
  let needsPick = false;
  const handlers: Array<{ readonly method: string; readonly pattern: string }> = [];
  for (const group of ordered) {
    const lastAnswer = [...group.answers.values()].pop()!.answer;
    const own = collections.get(group.pattern);
    const detail = detailOf(group);
    let body: string | undefined;
    if (own !== undefined && group.method === "GET") {
      const list = own.key === undefined ? `${own.name}.all()` : `{ ...${literal(own.rest)}, ${literal(own.key)}: ${own.name}.all() }`;
      body = own.headers === undefined && own.status === 200 ? `() => (${list})` : `() => reply({ status: ${own.status}, ${own.headers === undefined ? "" : `headers: ${literal(own.headers)}, `}body: ${list} })`;
    }
    else if (own !== undefined && group.method === "POST") body = `({ body }) => reply({ status: ${lastAnswer.status}, body: ${own.name}.insert(body) })`;
    else if (detail !== undefined && group.method === "GET") body = `({ params }) => ${detail.name}.get(params.id) ?? reply({ status: 404 })`;
    else if (detail !== undefined && (group.method === "PUT" || group.method === "PATCH")) body = `({ params, body }) => ${detail.name}.update(params.id, body) ?? reply({ status: 404 })`;
    else if (detail !== undefined && group.method === "DELETE") body = `({ params }) => (${detail.name}.remove(params.id) ? reply({ status: ${lastAnswer.status} }) : reply({ status: 404 }))`;
    if (body === undefined) {
      const answers = [...group.answers.entries()];
      const same = answers.every(([, entry]) => literal(entry.answer) === literal(lastAnswer));
      if (same) body = `() => reply(${literal(lastAnswer)})`;
      else {
        needsPick = true;
        body = `({ url }) => reply(pick({ ${answers.map(([key, entry]) => `${literal(key)}: ${literal(entry.answer)}`).join(", ")} }, url))`;
      }
    }
    lines.push(`  http.${group.method.toLowerCase()}(${literal(group.pattern)}, ${body});`);
    handlers.push({ method: group.method, pattern: group.pattern });
  }
  const seeds = [...collections.values()].map((collection) => `  const ${collection.name} = data(${literal(collection.name)}, ${literal(collection.rows)});`);
  const pick = needsPick
    ? [
        "  const pick = (answers, url) => {",
        "    const at = new URL(url);",
        "    const keys = [at.pathname + at.search, at.pathname, at.origin + at.pathname + at.search, at.origin + at.pathname];",
        "    for (const key of keys) if (answers[key] !== undefined) return answers[key];",
        "    const all = Object.values(answers);",
        "    return all[all.length - 1];",
        "  };",
      ]
    : [];
  const source = ["unframed.mock(({ http, data, reply }) => {", ...pick, ...seeds, ...lines, "});", ""].join("\n");
  return { source, handlers, collections: [...collections.values()].map((collection) => collection.name), responses: usable.length };
};

export const RECORD_RESPONSES = "Record API responses";
export const STOP_RECORDING_RESPONSES = "Stop recording API responses";
export const RECORDING_RESPONSES_FULL = "The recording is full, so later responses are not kept.";

export const recordedResponsesLabel = (responses: number): string => (responses === 1 ? "1 response" : `${responses} responses`);

export const recordSaveNote = (file: string): string =>
  `Saves the responses this Instance's pages get from their own origin as .unframed/mocks/${file}, so its Screens answer without the backend. Bodies stay on this computer, and credentials are left out.`;

export const OTHER_ORIGINS_SHOWN = 3;

const count = new Intl.NumberFormat("en-US");

export const otherOriginsNote = (origins: ReadonlyArray<string>, more: number, all: boolean): string => {
  const total = origins.length + more;
  const capped = total >= RECORD_OTHER_ORIGINS_COUNTED;
  const shown = all ? origins : origins.slice(0, OTHER_ORIGINS_SHOWN);
  const rest = total - shown.length;
  const restLabel = capped ? `at least ${count.format(rest)} more` : `${count.format(rest)} more`;
  const tail = rest === 0 ? "" : all ? ` and ${restLabel}, not listed` : ` and ${restLabel}`;
  const from = total === 1 ? "another origin" : `${count.format(total)}${capped ? " or more" : ""} other origins`;
  return `Not recorded, from ${from}: ${shown.join(", ")}${tail}. Ask the agent to record an origin you name.`;
};

export const NOTHING_RECORDED_YET = "Load or use the Screen to record responses.";

export const KEPT_IN_SHOWN = 3;

const listed = (items: ReadonlyArray<string>): string => {
  if (items.length > KEPT_IN_SHOWN) return `${items.slice(0, KEPT_IN_SHOWN).join(", ")} and ${count.format(items.length - KEPT_IN_SHOWN)} more`;
  return items.length <= 1 ? (items[0] ?? "") : `${items.slice(0, -1).join(", ")} and ${items.at(-1)}`;
};

export const recordSavedMessage = (result: {
  readonly file: string | null;
  readonly responses: number;
  readonly left: ReadonlyArray<LeftOut>;
  readonly keptIn: ReadonlyArray<{ readonly branch: string }>;
}): { readonly title: string; readonly description?: string } => {
  if (result.file === null) return { title: "Nothing was saved: no response could be kept." };
  const left = result.left.length === 0 ? undefined : `${result.left.length === 1 ? "1 response was" : `${result.left.length} responses were`} left out or cut to fit the size a mock file may be.`;
  const kept = result.keptIn.length === 0 ? undefined : `Kept your own ${result.file.split("/").at(-1)} in ${listed(result.keptIn.map((worktree) => worktree.branch))}.`;
  const description = [left, kept].filter((line) => line !== undefined).join(" ");
  return { title: `Saved ${recordedResponsesLabel(result.responses)} to ${result.file}`, ...(description === "" ? {} : { description }) };
};
