import { mkdir, readdir, readFile, rm } from "node:fs/promises";
import { join } from "node:path";
import { unframedError, type AppKit, type KitDefinition, type KitDraft, type KitEntry } from "@unframed/contracts";
import { kitRefusal, SYSTEM_KITS, systemKitPreset, type Kit } from "@unframed/domain";
import { writeFileAtomic } from "../atomicFile.ts";

export const KITS_FOLDER = ".kits";

const SHIPPED_REFUSAL = "Shipped kits are read-only. Duplicate it to edit.";
const UNKNOWN_KIT = "There is no kit with that id.";

export interface KitChange {
  readonly id: string;
  readonly version: number;
  readonly saved?: true;
  readonly removed?: true;
}

const asKit = (kit: Pick<AppKit, "name" | "modes" | "tokens" | "guidance">): Kit =>
  ({ format: 1, name: kit.name, modes: [...kit.modes], tokens: [...kit.tokens], ...(kit.guidance === undefined ? {} : { guidance: kit.guidance }) }) as Kit;

export const kitOfEntry = (kit: Pick<AppKit, "name" | "modes" | "tokens" | "guidance">): Kit => asKit(kit);

const checked = (definition: KitDefinition): KitDefinition => {
  const name = definition.name.trim();
  const body = { name, modes: definition.modes, tokens: definition.tokens, ...(definition.guidance === undefined || definition.guidance === "" ? {} : { guidance: definition.guidance }) };
  const refusal = kitRefusal(asKit(body));
  if (refusal !== null) throw unframedError("bad_request", refusal);
  return body;
};

const idPattern = /^[a-z0-9][a-z0-9-]{0,63}$/;

export class KitFiles {
  private queue: Promise<unknown> = Promise.resolve();
  private shipped: Promise<ReadonlyArray<AppKit>> | undefined;
  private readonly listeners = new Set<(change: KitChange) => void>();

  private readonly outputDir: () => Promise<string>;
  private readonly shippedText: (folder: string) => Promise<string | undefined>;

  constructor(outputDir: () => Promise<string>, shippedText: (folder: string) => Promise<string | undefined>) {
    this.outputDir = outputDir;
    this.shippedText = shippedText;
  }

  onChange(listener: (change: KitChange) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  private emit(change: KitChange) {
    for (const listener of this.listeners) listener(change);
  }

  private serial<T>(task: () => Promise<T>): Promise<T> {
    const run = this.queue.then(task, task);
    this.queue = run.catch(() => undefined);
    return run;
  }

  private async folder(): Promise<string> {
    return join(await this.outputDir(), KITS_FOLDER);
  }

  private shippedKits(): Promise<ReadonlyArray<AppKit>> {
    this.shipped ??= Promise.all(
      SYSTEM_KITS.map(async (entry) => {
        const markdown = await this.shippedText(entry.folder);
        if (markdown === undefined) return undefined;
        const preset = systemKitPreset(entry, markdown);
        if (preset.kind !== "kit") return undefined;
        const kit: AppKit = { format: 2, id: entry.id, name: entry.name, version: preset.revision, modes: preset.kit.modes, tokens: preset.kit.tokens, ...(preset.kit.guidance === undefined ? {} : { guidance: preset.kit.guidance }) };
        return kit;
      }),
    ).then((kits) => kits.filter((kit): kit is AppKit => kit !== undefined));
    return this.shipped;
  }

  private async isShipped(id: string): Promise<boolean> {
    return (await this.shippedKits()).some((kit) => kit.id === id);
  }

  private async readJson<T>(path: string): Promise<T | undefined> {
    const text = await readFile(path, "utf8").catch((error: NodeJS.ErrnoException) => {
      if (error.code === "ENOENT") return undefined;
      throw error;
    });
    if (text === undefined) return undefined;
    try {
      return JSON.parse(text) as T;
    } catch {
      return undefined;
    }
  }

  private async userKit(id: string): Promise<AppKit | undefined> {
    if (!idPattern.test(id)) return undefined;
    const kit = await this.readJson<AppKit>(join(await this.folder(), `${id}.json`));
    return kit !== undefined && kit.format === 2 && kit.id === id ? kit : undefined;
  }

  private async draftOf(id: string): Promise<KitDraft | undefined> {
    return this.readJson<KitDraft>(join(await this.folder(), `${id}.draft.json`));
  }

  private async entry(kit: AppKit, shipped: boolean): Promise<KitEntry> {
    const draft = shipped ? undefined : await this.draftOf(kit.id);
    return { ...kit, shipped, ...(draft === undefined ? {} : { draft }) };
  }

  async list(): Promise<KitEntry[]> {
    const folder = await this.folder();
    const names = await readdir(folder).catch(() => [] as string[]);
    const mine: AppKit[] = [];
    for (const name of names) {
      const match = /^([a-z0-9][a-z0-9-]*)\.json$/.exec(name);
      if (match === null) continue;
      const kit = await this.userKit(match[1]!);
      if (kit !== undefined) mine.push(kit);
    }
    mine.sort((a, b) => a.name.localeCompare(b.name));
    return [...(await Promise.all(mine.map((kit) => this.entry(kit, false)))), ...(await Promise.all((await this.shippedKits()).map((kit) => this.entry(kit, true))))];
  }

  async find(id: string): Promise<KitEntry | undefined> {
    const shipped = (await this.shippedKits()).find((kit) => kit.id === id);
    if (shipped !== undefined) return this.entry(shipped, true);
    const kit = await this.userKit(id);
    return kit === undefined ? undefined : this.entry(kit, false);
  }

  async get(id: string): Promise<KitEntry> {
    const kit = await this.find(id);
    if (kit === undefined) throw unframedError("not_found", UNKNOWN_KIT);
    return kit;
  }

  private async write(kit: AppKit): Promise<void> {
    const folder = await this.folder();
    await mkdir(folder, { recursive: true });
    await writeFileAtomic(join(folder, `${kit.id}.json`), `${JSON.stringify(kit, null, 2)}\n`);
  }

  private async mintId(name: string): Promise<string> {
    const slug =
      name
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, "-")
        .replace(/^-+|-+$/g, "")
        .slice(0, 40) || "kit";
    const stem = slug === "kit" || slug.startsWith("kit-") ? `my-${slug}` : slug;
    const taken = new Set((await this.list()).map((kit) => kit.id));
    for (let n = 1; ; n++) {
      const id = n === 1 ? stem : `${stem}-${n}`;
      if (!taken.has(id)) return id;
    }
  }

  async freeName(name: string): Promise<string> {
    const taken = new Set((await this.list()).map((kit) => kit.name.toLowerCase()));
    if (!taken.has(name.toLowerCase())) return name;
    for (let n = 2; ; n++) if (!taken.has(`${name} ${n}`.toLowerCase())) return `${name} ${n}`;
  }

  create(name: string, definition?: KitDefinition, options: { readonly uniqueName?: boolean } = {}): Promise<KitEntry> {
    return this.serial(async () => {
      const body = checked({ name, modes: definition?.modes ?? ["default"], tokens: definition?.tokens ?? [], ...(definition?.guidance === undefined ? {} : { guidance: definition.guidance }) });
      const finalName = options.uniqueName === true ? await this.freeName(body.name) : body.name;
      const kit: AppKit = { format: 2, id: await this.mintId(finalName), version: 1, ...body, name: finalName };
      await this.write(kit);
      this.emit({ id: kit.id, version: kit.version, saved: true });
      return this.entry(kit, false);
    });
  }

  private async editable(id: string): Promise<AppKit> {
    if (await this.isShipped(id)) throw unframedError("bad_request", SHIPPED_REFUSAL);
    const kit = await this.userKit(id);
    if (kit === undefined) throw unframedError("not_found", UNKNOWN_KIT);
    return kit;
  }

  save(id: string, definition: KitDefinition): Promise<KitEntry> {
    return this.serial(async () => {
      const current = await this.editable(id);
      const body = checked(definition);
      const { guidanceSummary: _summary, guidance: _guidance, ...rest } = current;
      const kit: AppKit = { ...rest, ...body, version: current.version + 1 };
      await this.write(kit);
      this.emit({ id, version: kit.version, saved: true });
      return this.entry(kit, false);
    });
  }

  setSummary(id: string, version: number, summary: string): Promise<void> {
    return this.serial(async () => {
      const current = await this.userKit(id);
      if (current === undefined || current.version !== version) return;
      await this.write({ ...current, guidanceSummary: summary });
      this.emit({ id, version });
    });
  }

  async duplicate(id: string): Promise<KitEntry> {
    const source = await this.get(id);
    return this.create(await this.freeName(`${source.name} copy`), { name: source.name, modes: source.modes, tokens: source.tokens, ...(source.guidance === undefined ? {} : { guidance: source.guidance }) });
  }

  remove(id: string): Promise<void> {
    return this.serial(async () => {
      const current = await this.editable(id);
      const folder = await this.folder();
      await rm(join(folder, `${id}.draft.json`), { force: true });
      await rm(join(folder, `${id}.json`), { force: true });
      this.emit({ id, version: current.version, removed: true });
    });
  }

  setDraft(id: string, definition: KitDefinition, source: KitDraft["source"]): Promise<KitEntry> {
    return this.serial(async () => {
      const current = await this.editable(id);
      const body = checked(definition);
      const draft: KitDraft = { ...body, source, at: new Date().toISOString() };
      const folder = await this.folder();
      await mkdir(folder, { recursive: true });
      await writeFileAtomic(join(folder, `${id}.draft.json`), `${JSON.stringify(draft, null, 2)}\n`);
      this.emit({ id, version: current.version });
      return this.entry(current, false);
    });
  }

  async saveDraft(id: string): Promise<KitEntry> {
    const draft = await this.draftOf(id);
    if (draft === undefined) throw unframedError("bad_request", "This kit has no draft.");
    const { source: _source, at: _at, ...definition } = draft;
    const saved = await this.save(id, definition);
    await rm(join(await this.folder(), `${id}.draft.json`), { force: true });
    const { draft: _draft, ...rest } = saved;
    return rest;
  }

  discardDraft(id: string): Promise<KitEntry> {
    return this.serial(async () => {
      const current = await this.editable(id);
      await rm(join(await this.folder(), `${id}.draft.json`), { force: true });
      this.emit({ id, version: current.version });
      return this.entry(current, false);
    });
  }
}
