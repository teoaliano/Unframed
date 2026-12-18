import { createHash } from "node:crypto";
import { mkdir, readdir, readFile, rename, rm, stat, utimes, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { lostOf, PICTURE_KEY, partExtension, pictureFile, pictureFileName, type PictureLost } from "@unframed/domain";

export const PICTURE_FOLDER = join(".cache", "pictures");
export const PART_LIMIT = 8 * 1_048_576;
export const SWEEP_GRACE_MS = 5 * 60_000;

export interface RenderedAt {
  readonly instance: string;
  readonly revision: string;
}

interface Remembered {
  readonly key: string;
  readonly at?: RenderedAt | undefined;
}

export interface PictureRasters {
  readonly png: Buffer;
  readonly w384: Buffer;
  readonly w128: Buffer;
}

const hashOf = (content: Buffer | string): string => createHash("sha256").update(content).digest("hex").slice(0, 40);

const exists = (path: string) =>
  stat(path).then(
    (info) => info.isFile(),
    () => false,
  );

let written = 0;

const drawing = new Map<string, Promise<void>>();
const locks = new Map<string, Promise<unknown>>();
const memos = new Map<string, Promise<Map<string, Remembered>>>();
const partsNamed = new Map<string, ReadonlySet<string>>();
const RASTER = /^([0-9a-f]{40})\.(?:w384\.|w128\.)?png$/;
const STORED = /^([0-9a-f]{40})\.(?:html|png|w384\.png|w128\.png|lost\.json)$/;
const NAMED_PART = /parts\/([0-9a-f]{40}\.[a-z0-9]+)/g;
const SIGNATURE = /^[0-9a-f]{40}$/;

export const rastersDrawn = async (dir: string, name: string): Promise<void> => {
  const key = RASTER.exec(name)?.[1];
  if (key !== undefined) await drawing.get(join(dir, key));
};

const writeAtomic = async (path: string, content: Buffer | string): Promise<void> => {
  await mkdir(dirname(path), { recursive: true });
  const temp = `${path}.${process.pid}.${++written}.tmp`;
  await writeFile(temp, content);
  await rename(temp, path);
};

const locked = <T>(at: string, run: () => Promise<T>): Promise<T> => {
  const next = (locks.get(at) ?? Promise.resolve()).then(run, run);
  const settled = next.catch(() => undefined);
  locks.set(at, settled);
  void settled.then(() => {
    if (locks.get(at) === settled) locks.delete(at);
  });
  return next;
};

const writeOnce = (lock: string, path: string, content: Buffer | string): Promise<void> =>
  locked(lock, async () => {
    if (await exists(path)) {
      const now = new Date();
      await utimes(path, now, now).catch(() => undefined);
      return;
    }
    await writeAtomic(path, content);
  });

const writeRasters = async (dir: string, key: string, rasters: PictureRasters): Promise<void> => {
  const at = join(dir, key);
  await writeOnce(at, join(dir, pictureFile(key, "w128")), rasters.w128);
  await writeOnce(at, join(dir, pictureFile(key, "w384")), rasters.w384);
  await writeOnce(at, join(dir, pictureFile(key, "full")), rasters.png);
};

const modifiedAt = (path: string): Promise<number> =>
  stat(path).then(
    (info) => info.mtimeMs,
    () => Number.POSITIVE_INFINITY,
  );

const listed = (dir: string): Promise<string[]> => readdir(dir).catch(() => []);

const rememberedOf = (text: string): Remembered | undefined => {
  if (PICTURE_KEY.test(text)) return { key: text };
  try {
    const entry = JSON.parse(text) as { key?: unknown; instance?: unknown; revision?: unknown };
    if (typeof entry.key !== "string" || !PICTURE_KEY.test(entry.key)) return undefined;
    return typeof entry.instance === "string" && typeof entry.revision === "string" ? { key: entry.key, at: { instance: entry.instance, revision: entry.revision } } : { key: entry.key };
  } catch {
    return undefined;
  }
};

const readMemo = async (dir: string): Promise<Map<string, Remembered>> => {
  const folder = join(dir, "signatures");
  const entries = await Promise.all(
    (await listed(folder)).filter((name) => SIGNATURE.test(name)).map(async (name) => [name, rememberedOf(await readFile(join(folder, name), "utf8").catch(() => ""))] as const),
  );
  return new Map(entries.flatMap(([name, entry]) => (entry === undefined ? [] : [[name, entry] as const])));
};

const memoOf = (dir: string): Promise<Map<string, Remembered>> => {
  const known = memos.get(dir) ?? readMemo(dir);
  memos.set(dir, known);
  return known;
};

const namedBy = async (path: string): Promise<ReadonlySet<string>> => {
  const known = partsNamed.get(path);
  if (known !== undefined) return known;
  const html = await readFile(path, "utf8").catch(() => undefined);
  const names = new Set([...(html ?? "").matchAll(NAMED_PART)].map((match) => match[1]!));
  if (html !== undefined) partsNamed.set(path, names);
  return names;
};

const keyFiles = (key: string): string[] => [...(["html", "full", "w384", "w128"] as const).map((variant) => pictureFile(key, variant)), `${key}.lost.json`];

const removeKey = async (dir: string, key: string): Promise<void> => {
  partsNamed.delete(join(dir, pictureFile(key, "html")));
  await Promise.all(keyFiles(key).map((name) => rm(join(dir, name), { force: true })));
};

export class PictureStore {
  private readonly folder: (project: string) => Promise<string | undefined>;

  constructor(folder: (project: string) => Promise<string | undefined>) {
    this.folder = folder;
  }

  private async dir(project: string): Promise<string | undefined> {
    const folder = await this.folder(project);
    return folder === undefined ? undefined : join(folder, PICTURE_FOLDER);
  }

  async putPart(project: string, bytes: Buffer, type: string): Promise<string | undefined> {
    const extension = partExtension(type);
    const dir = await this.dir(project);
    if (extension === undefined || dir === undefined || bytes.length > PART_LIMIT) return undefined;
    const name = `${hashOf(bytes)}.${extension}`;
    await writeOnce(join(dir, "parts", name), join(dir, "parts", name), bytes);
    return name;
  }

  async putPicture(project: string, picture: PictureRasters & { readonly html?: string | undefined; readonly w: number; readonly h: number }): Promise<string | undefined> {
    const dir = await this.dir(project);
    if (dir === undefined) return undefined;
    const key = picture.html === undefined ? hashOf(picture.png) : pictureKey(picture.html, picture.w, picture.h);
    if (picture.html !== undefined) await writeOnce(join(dir, key), join(dir, pictureFile(key, "html")), picture.html);
    await writeRasters(dir, key, picture);
    return key;
  }

  async putHtml(project: string, html: string, w: number, h: number): Promise<string | undefined> {
    const dir = await this.dir(project);
    if (dir === undefined) return undefined;
    const key = pictureKey(html, w, h);
    await writeOnce(join(dir, key), join(dir, pictureFile(key, "html")), html);
    return key;
  }

  async draw(project: string, key: string, rasters: () => Promise<PictureRasters | undefined>): Promise<void> {
    const dir = await this.dir(project);
    if (dir === undefined || !PICTURE_KEY.test(key)) return;
    const at = join(dir, key);
    if (drawing.has(at)) return;
    const pending = (async () => {
      const drawn = await rasters().catch(() => undefined);
      if (drawn === undefined) return;
      await writeRasters(dir, key, drawn);
    })()
      .catch(() => undefined)
      .finally(() => drawing.delete(at));
    drawing.set(at, pending);
  }

  async remove(project: string, key: string): Promise<void> {
    const dir = await this.dir(project);
    if (dir === undefined || !PICTURE_KEY.test(key)) return;
    await drawing.get(join(dir, key));
    await locked(join(dir, key), () => removeKey(dir, key));
  }

  async sweep(project: string, keep?: ReadonlySet<string>): Promise<void> {
    const dir = await this.dir(project);
    if (dir === undefined) return;
    const before = Date.now() - SWEEP_GRACE_MS;
    const old = async (path: string) => (await modifiedAt(path)) < before;
    const removeIfOld = async (path: string) => {
      if (await old(path)) await rm(path, { force: true });
    };
    const stale = async (paths: ReadonlyArray<string>) => (await Promise.all(paths.map((path) => modifiedAt(path)))).every((at) => at < before || at === Number.POSITIVE_INFINITY);
    const byKey = new Map<string, string[]>();
    for (const name of await listed(dir)) {
      if (name.endsWith(".tmp")) {
        await removeIfOld(join(dir, name));
        continue;
      }
      const key = STORED.exec(name)?.[1];
      if (key !== undefined) byKey.set(key, [...(byKey.get(key) ?? []), name]);
    }
    const needed = new Set<string>();
    for (const [key, names] of byKey) {
      if (keep !== undefined && !keep.has(key)) {
        const removed = await locked(join(dir, key), async () => {
          if (drawing.has(join(dir, key)) || !(await stale(keyFiles(key).map((name) => join(dir, name))))) return false;
          await removeKey(dir, key);
          return true;
        });
        if (removed) continue;
      }
      if (names.includes(pictureFile(key, "html"))) for (const part of await namedBy(join(dir, pictureFile(key, "html")))) needed.add(part);
    }
    for (const folder of ["parts", "signatures"]) {
      for (const name of await listed(join(dir, folder))) {
        const path = join(dir, folder, name);
        if (name.endsWith(".tmp")) await removeIfOld(path);
        else if (folder === "parts" && !needed.has(name)) await locked(path, () => removeIfOld(path));
      }
    }
  }

  async remembered(project: string): Promise<ReadonlySet<string>> {
    const dir = await this.dir(project);
    return dir === undefined ? new Set() : new Set([...(await memoOf(dir)).values()].map((entry) => entry.key));
  }

  async putLost(project: string, key: string, lost: PictureLost | undefined): Promise<boolean> {
    const dir = await this.dir(project);
    if (dir === undefined || !PICTURE_KEY.test(key)) return false;
    const path = join(dir, `${key}.lost.json`);
    return locked(join(dir, key), async () => {
      const text = lost === undefined ? undefined : JSON.stringify(lost);
      if ((await readFile(path, "utf8").catch(() => undefined)) === text) return false;
      if (text === undefined) await rm(path, { force: true });
      else await writeAtomic(path, text);
      return true;
    });
  }

  async lost(project: string, key: string): Promise<PictureLost | undefined> {
    const dir = await this.dir(project);
    if (dir === undefined || !PICTURE_KEY.test(key)) return undefined;
    const text = await readFile(join(dir, `${key}.lost.json`), "utf8").catch(() => undefined);
    if (text === undefined) return undefined;
    try {
      return lostOf(JSON.parse(text));
    } catch {
      return undefined;
    }
  }

  async stored(project: string, key: string): Promise<boolean> {
    const dir = await this.dir(project);
    if (dir === undefined || !PICTURE_KEY.test(key)) return false;
    const found = await Promise.all((["html", "full"] as const).map((variant) => exists(join(dir, pictureFile(key, variant)))));
    return found.some(Boolean);
  }

  async drawn(project: string, key: string, waitMs: number): Promise<boolean> {
    const dir = await this.dir(project);
    if (dir === undefined || !PICTURE_KEY.test(key)) return false;
    const pending = drawing.get(join(dir, key));
    if (pending !== undefined) {
      let timer: ReturnType<typeof setTimeout> | undefined;
      await Promise.race([pending, new Promise<void>((resolve) => (timer = setTimeout(resolve, waitMs)))]);
      clearTimeout(timer);
    }
    return this.has(project, key);
  }

  async has(project: string, key: string): Promise<boolean> {
    const dir = await this.dir(project);
    if (dir === undefined || !PICTURE_KEY.test(key)) return false;
    const found = await Promise.all((["full", "w384", "w128"] as const).map((variant) => exists(join(dir, pictureFile(key, variant)))));
    return found.every(Boolean);
  }

  async reuse(project: string, key: string): Promise<boolean> {
    const dir = await this.dir(project);
    if (dir === undefined || !PICTURE_KEY.test(key)) return false;
    return locked(join(dir, key), async () => {
      const now = new Date();
      const touched = await Promise.all(keyFiles(key).map((name) => utimes(join(dir, name), now, now).then(() => name, () => undefined)));
      return (["full", "w384", "w128"] as const).every((variant) => touched.includes(pictureFile(key, variant)));
    });
  }

  async keyFor(project: string, signature: string): Promise<string | undefined> {
    const dir = await this.dir(project);
    return dir === undefined ? undefined : (await memoOf(dir)).get(hashOf(signature))?.key;
  }

  async remember(project: string, signature: string, key: string, at: RenderedAt): Promise<void> {
    const dir = await this.dir(project);
    if (dir === undefined || !PICTURE_KEY.test(key)) return;
    const memo = await memoOf(dir);
    const name = hashOf(signature);
    const known = memo.get(name);
    if (known?.key === key && known.at?.instance === at.instance && known.at.revision === at.revision) return;
    await writeAtomic(join(dir, "signatures", name), JSON.stringify({ key, instance: at.instance, revision: at.revision }));
    memo.set(name, { key, at });
  }

  async forgetRemembered(project: string, stale: (at: RenderedAt | undefined) => Promise<boolean>): Promise<void> {
    const dir = await this.dir(project);
    if (dir === undefined) return;
    const memo = await memoOf(dir);
    for (const [name, entry] of [...memo]) {
      if (!(await stale(entry.at)) || memo.get(name) !== entry) continue;
      memo.delete(name);
      await rm(join(dir, "signatures", name), { force: true });
    }
  }

  async path(project: string, name: string): Promise<string | undefined> {
    const dir = await this.dir(project);
    return dir === undefined || pictureFileName(name) === undefined ? undefined : join(dir, name);
  }

  async read(project: string, name: string): Promise<Buffer | undefined> {
    const path = await this.path(project, name);
    return path === undefined ? undefined : readFile(path).catch(() => undefined);
  }
}

export const pictureKey = (html: string, w: number, h: number): string => hashOf(`${Math.round(w)}x${Math.round(h)}\n${html}`);
