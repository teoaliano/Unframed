import { parseAssetMarker, projectFileMarker } from "@unframed/contracts";
import { pastedFileName, PREVIEW_SIZES } from "@unframed/domain";
import type { TLAsset, TLAssetContext, TLAssetStore } from "tldraw";
import type { PreviewRequest, PreviewResult } from "./previews.worker.ts";

export const fileUrl = (project: string, file: string): string =>
  `/api/file/${encodeURIComponent(project)}/${encodeURIComponent(file)}`;

export const previewUrl = (project: string, file: string, size: number): string => `${fileUrl(project, file)}?preview=${size}`;

export const isAssetMarker = (url: string): boolean => parseAssetMarker(url) !== undefined;

const PREVIEWABLE = new Set(["image/png", "image/jpeg", "image/webp", "image/avif"]);

export class UploadFailed extends Error {}

export interface Uploaded {
  readonly file: string;
  readonly fileName: string;
  readonly bytes: number;
  readonly mime: string;
}

export const uploadFile = async (project: string, file: Blob, name: string, signal?: AbortSignal, sidecar?: Readonly<Record<string, string>>): Promise<Uploaded> => {
  const query = new URLSearchParams({ name, ...sidecar });
  const response = await fetch(`/api/projects/${encodeURIComponent(project)}/files?${query.toString()}`, {
    method: "POST",
    body: file,
    headers: { "content-type": file.type || "application/octet-stream" },
    ...(signal === undefined ? {} : { signal }),
  });
  const answer = (await response.json().catch(() => ({}))) as Partial<Uploaded> & { error?: string };
  if (!response.ok || typeof answer.file !== "string") {
    throw new UploadFailed(answer.error ?? `The engine answered ${response.status}.`);
  }
  return answer as Uploaded;
};

export class Previews {
  private readonly known = new Map<string, Promise<ReadonlySet<number>>>();
  private worker: Worker | undefined;
  private nextId = 0;
  private readonly waiting = new Map<number, (result: PreviewResult) => void>();
  private readonly project: string;

  constructor(project: string) {
    this.project = project;
  }

  private post(file: string, sizes: ReadonlyArray<number> = PREVIEW_SIZES, check = false): Promise<PreviewResult> {
    this.worker ??= this.startWorker();
    const id = this.nextId++;
    return new Promise((resolve) => {
      this.waiting.set(id, resolve);
      this.worker!.postMessage({ id, project: this.project, file, sizes: [...sizes], check } satisfies PreviewRequest);
    });
  }

  private startWorker(): Worker {
    const worker = new Worker(new URL("./previews.worker.ts", import.meta.url), { type: "module" });
    worker.onmessage = (event: MessageEvent<PreviewResult>) => {
      this.waiting.get(event.data.id)?.(event.data);
      this.waiting.delete(event.data.id);
    };
    return worker;
  }

  make(file: string, meanwhile: ReadonlySet<number> = new Set()): Promise<ReadonlySet<number>> {
    this.known.set(file, Promise.resolve(meanwhile));
    const made = this.post(file).then((result) => new Set(result.made) as ReadonlySet<number>);
    void made.then((sizes) => this.known.set(file, Promise.resolve(sizes)));
    return made;
  }

  available(file: string, longest: number): Promise<ReadonlySet<number>> {
    const cached = this.known.get(file);
    if (cached) return cached;
    const expected = PREVIEW_SIZES.filter((size) => longest > size);
    const found = this.post(file, expected, true).then((result) => {
      const good = new Set(result.made);
      if (good.size < expected.length) void this.make(file, good);
      return good as ReadonlySet<number>;
    });
    this.known.set(file, found);
    return found;
  }

  dispose(): void {
    this.worker?.terminate();
    this.worker = undefined;
  }
}

const longestSide = (asset: TLAsset): number => {
  const props = asset.props as { w?: number; h?: number };
  return Math.max(props.w ?? 0, props.h ?? 0);
};

export const createAssetStore = (project: string, previews: Previews): TLAssetStore => ({
  async upload(asset, file, abortSignal) {
    const kind = asset.type === "video" ? "video" : "image";
    const name = file.name || pastedFileName(kind, file.type);
    const saved = await uploadFile(project, file, name, abortSignal);
    if (kind === "image" && PREVIEWABLE.has(saved.mime)) void previews.make(saved.file);
    return { src: projectFileMarker(saved.file) };
  },

  async resolve(asset: TLAsset, ctx: TLAssetContext) {
    const src = (asset.props as { src?: string | null }).src;
    if (!src) return null;
    if (src.startsWith("data:") || src.startsWith("blob:")) return src;
    const marker = parseAssetMarker(src);
    if (!marker) return null;
    if (marker.kind === "link") return marker.url;
    if (marker.kind === "preset-file") return null;
    const original = fileUrl(project, marker.file);
    const mime = (asset.props as { mimeType?: string | null }).mimeType ?? "";
    if (asset.type !== "image" || ctx.shouldResolveToOriginal || !PREVIEWABLE.has(mime)) return original;
    const needed = longestSide(asset) * ctx.screenScale * ctx.dpr;
    if (needed > 2048) return original;
    const available = await previews.available(marker.file, longestSide(asset));
    const target = PREVIEW_SIZES.find((size) => size >= needed);
    return target !== undefined && available.has(target) ? previewUrl(project, marker.file, target) : original;
  },
});
