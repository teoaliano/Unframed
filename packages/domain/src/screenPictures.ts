export const PICTURE_KEY = /^[a-f0-9]{40}$/;

export const pictureKeyOf = (props: { readonly picture?: string | undefined }): string | undefined => (props.picture !== undefined && PICTURE_KEY.test(props.picture) ? props.picture : undefined);

export type PictureVariant = "w128" | "w384" | "full" | "html";

export const PICTURE_POLICY = "default-src 'none'; img-src 'self' data:; style-src 'unsafe-inline'; font-src 'self' data:; sandbox";

const PICTURE_FILE = /^[a-f0-9]{40}(?:\.w128\.png|\.w384\.png|\.png|\.html)$/;
const PART_FILE = /^parts\/[a-f0-9]{40}\.(?:png|jpg|gif|webp|svg|avif|woff2|woff|ttf|otf)$/;

export const pictureFile = (key: string, variant: PictureVariant): string =>
  variant === "full" ? `${key}.png` : variant === "html" ? `${key}.html` : `${key}.${variant}.png`;

export const pictureUrl = (project: string, key: string, variant: PictureVariant): string => `/api/pictures/${encodeURIComponent(project)}/${pictureFile(key, variant)}`;

export const picturePartsUrl = (project: string): string => `/api/pictures/${encodeURIComponent(project)}/parts/`;

export const pictureFileName = (name: string): string | undefined => (PICTURE_FILE.test(name) || PART_FILE.test(name) ? name : undefined);

const PART_TYPES: Readonly<Record<string, readonly [string, ...string[]]>> = {
  png: ["image/png"],
  jpg: ["image/jpeg"],
  gif: ["image/gif"],
  webp: ["image/webp"],
  svg: ["image/svg+xml"],
  avif: ["image/avif"],
  woff2: ["font/woff2", "application/font-woff2"],
  woff: ["font/woff", "application/font-woff"],
  ttf: ["font/ttf", "application/x-font-ttf"],
  otf: ["font/otf"],
};

export const partExtension = (contentType: string): string | undefined => {
  const bare = contentType.split(";")[0]!.trim().toLowerCase();
  return Object.keys(PART_TYPES).find((extension) => PART_TYPES[extension]!.includes(bare));
};

export const pictureContentType = (name: string): string => {
  if (name.endsWith(".html")) return "text/html; charset=utf-8";
  const extension = /\.([a-z0-9]+)$/.exec(name)?.[1];
  return (extension !== undefined && Object.hasOwn(PART_TYPES, extension) ? PART_TYPES[extension]![0] : undefined) ?? "application/octet-stream";
};

export interface ScreenSignatureInput {
  readonly instance: string;
  readonly revision: string;
  readonly route: string;
  readonly steps?: ReadonlyArray<unknown> | undefined;
  readonly mocks?: ReadonlyArray<unknown> | undefined;
  readonly seed?: unknown;
  readonly w: number;
  readonly h: number;
  readonly dials?: Readonly<Record<string, unknown>> | null | undefined;
  readonly appearance?: "light" | "dark" | undefined;
  readonly storage?: string | undefined;
}

const canonical = (value: unknown): unknown => {
  if (Array.isArray(value)) return value.map(canonical);
  if (value === null || typeof value !== "object") return value;
  const sorted: Record<string, unknown> = {};
  for (const key of Object.keys(value).sort()) {
    const item = (value as Record<string, unknown>)[key];
    if (item !== undefined) sorted[key] = canonical(item);
  }
  return sorted;
};

export const screenSignature = (input: ScreenSignatureInput): string =>
  JSON.stringify(
    canonical({
      instance: input.instance,
      revision: input.revision,
      route: input.route,
      steps: input.steps ?? [],
      mocks: input.mocks ?? [],
      ...(input.seed === undefined || input.seed === null ? {} : { seed: input.seed }),
      w: Math.round(input.w),
      h: Math.round(input.h),
      dials: input.dials ?? null,
      ...(input.appearance === undefined ? {} : { appearance: input.appearance }),
      ...(input.storage === undefined ? {} : { storage: input.storage }),
    }),
  );

export const resolvePictureParts = (html: string, names: ReadonlyArray<string | undefined>): string =>
  html.replace(/uf-part:(\d+)/g, (_match, index: string) => {
    const name = names[Number(index)];
    return name === undefined ? "data:," : `parts/${name}`;
  });

export interface PictureLost {
  readonly sheets: ReadonlyArray<string>;
  readonly canvases: number;
  readonly videos: number;
  readonly frames: number;
}

export const NOTHING_LOST: PictureLost = { sheets: [], canvases: 0, videos: 0, frames: 0 };

const LOST_SHEETS_MAX = 20;
const LOST_SHEET_MAX_CHARS = 2048;

const count = (value: unknown): number => (typeof value === "number" && Number.isFinite(value) && value > 0 ? Math.floor(value) : 0);

export const lostOf = (value: unknown): PictureLost => {
  if (typeof value !== "object" || value === null) return NOTHING_LOST;
  const given = value as { sheets?: unknown; canvases?: unknown; videos?: unknown; frames?: unknown };
  const sheets = Array.isArray(given.sheets) ? [...new Set(given.sheets.filter((sheet): sheet is string => typeof sheet === "string" && sheet !== "" && sheet.length <= LOST_SHEET_MAX_CHARS))].slice(0, LOST_SHEETS_MAX) : [];
  return { sheets, canvases: count(given.canvases), videos: count(given.videos), frames: count(given.frames) };
};

export const lostSomething = (lost: PictureLost): boolean => lost.sheets.length > 0 || lost.canvases > 0 || lost.videos > 0 || lost.frames > 0;

const counted = (n: number, one: string, many: string): string => `${n} ${n === 1 ? one : many}`;

const sheetName = (url: string): string => {
  try {
    const parsed = new URL(url);
    return `${parsed.host}${parsed.pathname}`;
  } catch {
    return url;
  }
};

export const lostWords = (lost: PictureLost): string => {
  const missing = [
    lost.sheets.length === 0 ? undefined : counted(lost.sheets.length, "stylesheet", "stylesheets"),
    lost.canvases === 0 ? undefined : counted(lost.canvases, "canvas", "canvases"),
    lost.videos === 0 ? undefined : counted(lost.videos, "video", "videos"),
    lost.frames === 0 ? undefined : counted(lost.frames, "embedded page", "embedded pages"),
  ].filter((part): part is string => part !== undefined);
  if (missing.length === 0) return "";
  const list = missing.length === 1 ? missing[0]! : `${missing.slice(0, -1).join(", ")} and ${missing.at(-1)}`;
  return `This picture is missing ${list}.`;
};

export const lostDetail = (lost: PictureLost): string => {
  const line = lostWords(lost);
  return lost.sheets.length === 0 ? line : `${line} ${lost.sheets.length === 1 ? "Stylesheet" : "Stylesheets"} it could not read: ${lost.sheets.map(sheetName).join(", ")}.`;
};

export interface CaptureContent {
  readonly html: string;
  readonly parts: ReadonlyArray<{ readonly url: string; readonly type: string; readonly data: string | null }>;
  readonly lost?: unknown;
}

export function captureDigest(content: CaptureContent, memo?: Map<string, string>): string {
  const MEMO_FROM = 4096;
  const hash = (text: string): string => {
    let a = 0x811c9dc5;
    let b = 0x5bd1e995;
    let c = 0x1b873593;
    let d = 0xcc9e2d51;
    const size = text.length;
    const whole = size - (size % 4);
    let index = 0;
    for (; index < whole; index += 4) {
      a = Math.imul(a ^ text.charCodeAt(index), 0x01000193);
      b = Math.imul(b ^ text.charCodeAt(index + 1), 0x01000193);
      c = Math.imul(c ^ text.charCodeAt(index + 2), 0x01000193);
      d = Math.imul(d ^ text.charCodeAt(index + 3), 0x01000193);
    }
    for (; index < size; index += 1) a = Math.imul(a ^ text.charCodeAt(index), 0x01000193);
    return `${(a >>> 0).toString(16)}.${(b >>> 0).toString(16)}.${(c >>> 0).toString(16)}.${(d >>> 0).toString(16)}.${size}`;
  };
  const seen = new Set<string>();
  const partHash = (data: string | null): string => {
    if (data === null) return "-";
    if (memo === undefined || data.length < MEMO_FROM) return hash(data);
    seen.add(data);
    let known = memo.get(data);
    if (known === undefined) {
      known = hash(data);
      memo.set(data, known);
    }
    return known;
  };
  const fields = [hash(content.html), `${content.parts.length}`, content.lost === undefined ? "-" : hash(JSON.stringify(content.lost))];
  for (const part of content.parts) fields.push(hash(part.url), hash(part.type), partHash(part.data));
  if (memo !== undefined) for (const data of memo.keys()) if (!seen.has(data)) memo.delete(data);
  return hash(fields.join("|"));
}

export const CAPTURE_MAX_BYTES = 48 * 1_048_576;

const CAPTURE_OVERHEAD_BYTES = 1024;
const PART_OVERHEAD_BYTES = 64;

const jsonBytes = (text: string): number => {
  let bytes = 2;
  for (let index = 0; index < text.length; index += 1) {
    const code = text.charCodeAt(index);
    if (code === 0x22 || code === 0x5c || code === 0x08 || code === 0x09 || code === 0x0a || code === 0x0c || code === 0x0d) bytes += 2;
    else if (code < 0x20) bytes += 6;
    else if (code < 0x80) bytes += 1;
    else if (code < 0x800) bytes += 2;
    else if (code >= 0xd800 && code <= 0xdbff && index + 1 < text.length && (text.charCodeAt(index + 1) & 0xfc00) === 0xdc00) {
      bytes += 4;
      index += 1;
    } else if (code >= 0xd800 && code <= 0xdfff) bytes += 6;
    else bytes += 3;
  }
  return bytes;
};

export const captureFits = (html: string, parts: ReadonlyArray<{ readonly url: string; readonly type: string; readonly data: string | null }>, budget: number = CAPTURE_MAX_BYTES): boolean => {
  let least = CAPTURE_OVERHEAD_BYTES + html.length;
  for (const part of parts) least += PART_OVERHEAD_BYTES + part.url.length + part.type.length + (part.data?.length ?? 0);
  if (least > budget) return false;
  let bytes = CAPTURE_OVERHEAD_BYTES + jsonBytes(html);
  for (const part of parts) bytes += PART_OVERHEAD_BYTES + jsonBytes(part.url) + jsonBytes(part.type) + (part.data === null ? 4 : part.data.length + 2);
  return bytes <= budget;
};

export class RecentMap<K, V> extends Map<K, V> {
  readonly limit: number;
  private readonly dropped: ((value: V, key: K) => void) | undefined;

  constructor(limit: number, dropped?: (value: V, key: K) => void) {
    super();
    this.limit = limit;
    this.dropped = dropped;
  }

  override get(key: K): V | undefined {
    const value = super.get(key);
    if (value !== undefined) {
      super.delete(key);
      super.set(key, value);
    }
    return value;
  }

  override set(key: K, value: V): this {
    const before = super.get(key);
    const had = super.has(key);
    super.delete(key);
    super.set(key, value);
    if (had && before !== value) this.dropped?.(before as V, key);
    for (const oldest of this.keys()) {
      if (this.size <= this.limit) break;
      this.delete(oldest);
    }
    return this;
  }

  override delete(key: K): boolean {
    if (!super.has(key)) return false;
    const value = super.get(key) as V;
    super.delete(key);
    this.dropped?.(value, key);
    return true;
  }

  override clear(): void {
    for (const key of [...this.keys()]) this.delete(key);
  }
}
