export interface PreviewRequest {
  readonly id: number;
  readonly project: string;
  readonly file: string;
  readonly sizes: ReadonlyArray<number>;
  readonly check?: boolean;
}

export interface PreviewResult {
  readonly id: number;
  readonly made: number[];
  readonly longest?: number;
  readonly error?: string;
}

const fileUrl = (project: string, file: string) => `/api/file/${encodeURIComponent(project)}/${encodeURIComponent(file)}`;

const make = async ({ id, project, file, sizes }: PreviewRequest): Promise<PreviewResult> => {
  const response = await fetch(fileUrl(project, file));
  if (!response.ok) return { id, made: [], error: `the original answered ${response.status}` };
  const blob = await response.blob();
  const original = await createImageBitmap(blob);
  const longest = Math.max(original.width, original.height);
  const made: number[] = [];
  for (const size of sizes) {
    if (longest <= size) continue;
    const scale = size / longest;
    const width = Math.max(1, Math.round(original.width * scale));
    const height = Math.max(1, Math.round(original.height * scale));
    const bitmap = await createImageBitmap(original, { resizeWidth: width, resizeHeight: height, resizeQuality: "high" });
    const canvas = new OffscreenCanvas(width, height);
    canvas.getContext("2d")!.drawImage(bitmap, 0, 0);
    bitmap.close();
    const webp = await canvas.convertToBlob({ type: "image/webp", quality: 0.86 });
    const upload = await fetch(
      `/api/projects/${encodeURIComponent(project)}/files?name=${encodeURIComponent(file)}&preview=${size}`,
      { method: "POST", body: webp, headers: { "content-type": "image/webp" } },
    );
    if (upload.ok) made.push(size);
  }
  original.close();
  return { id, made, longest };
};

const decodes = async (url: string): Promise<boolean> => {
  try {
    const response = await fetch(url);
    if (!response.ok) return false;
    (await createImageBitmap(await response.blob())).close();
    return true;
  } catch {
    return false;
  }
};

const check = async ({ id, project, file, sizes }: PreviewRequest): Promise<PreviewResult> => {
  const good = await Promise.all(sizes.map((size) => decodes(`${fileUrl(project, file)}?preview=${size}`)));
  return { id, made: sizes.filter((_, index) => good[index]) };
};

let makesOneAtATime: Promise<unknown> = Promise.resolve();

self.onmessage = (event: MessageEvent<PreviewRequest>) => {
  const run = () =>
    (event.data.check ? check : make)(event.data).then(
      (result) => self.postMessage(result),
      (error: unknown) => self.postMessage({ id: event.data.id, made: [], error: String(error) } satisfies PreviewResult),
    );
  if (event.data.check) void run();
  else makesOneAtATime = makesOneAtATime.then(run);
};
