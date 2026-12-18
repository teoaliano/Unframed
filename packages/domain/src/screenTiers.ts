export type FrameState = "none" | "warming" | "live" | "demoting" | "parked";
export type PictureLevel = "tiny" | "small" | "page";
export type PageCopyState = "none" | "queued" | "loading" | "built" | "missing";
export type ScreenTier = "picture" | "snapshot" | "warming" | "live" | "demoting" | "parked";

export const TIER_BUDGETS = { live: 1, warming: 1, parked: 3, pageLoads: 4 } as const;

export const DEMOTE_WAIT_MS = 2500;

export const TINY_DEVICE_PX = 160;
export const SMALL_CSS_PX = 230;

export interface TierEntry {
  readonly frame: FrameState;
  readonly level: PictureLevel;
  readonly near: boolean;
  readonly visible: boolean;
  readonly upright: boolean;
  readonly distance: number;
  readonly pictured: boolean;
  readonly page: PageCopyState;
  readonly capture: boolean;
  readonly used: boolean;
}

export interface ViewScreen {
  readonly id: string;
  readonly width: number;
  readonly dpr: number;
  readonly near: boolean;
  readonly visible: boolean;
  readonly upright: boolean;
  readonly distance: number;
  readonly pictured: boolean;
}

export interface PredictedScreen {
  readonly id: string;
  readonly width: number;
  readonly dpr: number;
}

export interface ZoomSample {
  readonly at: number;
  readonly z: number;
}

export const PREDICT_WINDOW_MS = 100;
export const PREDICT_AHEAD_MS = 200;
const PREDICT_REACH = 4;

export const predictZoom = (samples: ReadonlyArray<ZoomSample>, aheadMs: number): number | undefined => {
  const last = samples.at(-1);
  if (last === undefined) return undefined;
  const first = samples.find((sample) => last.at - sample.at <= PREDICT_WINDOW_MS)!;
  const span = last.at - first.at;
  if (span <= 0 || first.z <= 0 || last.z <= 0) return undefined;
  const ratio = (last.z / first.z) ** (aheadMs / span);
  return last.z * Math.min(PREDICT_REACH, Math.max(1 / PREDICT_REACH, ratio));
};

export type TierEvent =
  | { readonly type: "view"; readonly screens: ReadonlyArray<ViewScreen> }
  | { readonly type: "predict"; readonly screens: ReadonlyArray<PredictedScreen> }
  | { readonly type: "camera"; readonly moving: boolean }
  | { readonly type: "activate"; readonly id: string }
  | { readonly type: "edited"; readonly id: string; readonly running: boolean }
  | { readonly type: "deactivate" }
  | { readonly type: "hold"; readonly id: string | undefined }
  | { readonly type: "ready"; readonly id: string }
  | { readonly type: "used"; readonly id: string; readonly used: boolean }
  | { readonly type: "loadFailed"; readonly id: string }
  | { readonly type: "pageBuilt"; readonly id: string }
  | { readonly type: "pageMissing"; readonly id: string }
  | { readonly type: "picture"; readonly id: string }
  | { readonly type: "captured"; readonly id: string }
  | { readonly type: "captureFailed"; readonly id: string }
  | { readonly type: "hidden"; readonly hidden: boolean };

export interface TierState {
  readonly entries: ReadonlyMap<string, TierEntry>;
  readonly active: string | undefined;
  readonly held: string | undefined;
  readonly parked: ReadonlyArray<string>;
  readonly moving: boolean;
  readonly pending: Extract<TierEvent, { type: "view" }> | undefined;
}

export const pictureLevel = (width: number, dpr: number): PictureLevel => (width * dpr <= TINY_DEVICE_PX ? "tiny" : width <= SMALL_CSS_PX ? "small" : "page");

export const tierOf = (entry: TierEntry): ScreenTier =>
  entry.frame === "none" ? (entry.page === "built" ? "snapshot" : "picture") : entry.frame;

export const emptyTiers = (): TierState => ({ entries: new Map(), active: undefined, held: undefined, parked: [], moving: false, pending: undefined });

const FRESH: TierEntry = { frame: "none", level: "small", near: true, visible: true, upright: true, distance: 0, pictured: false, page: "none", capture: false, used: false };

const same = (a: TierEntry, b: TierEntry): boolean =>
  a.frame === b.frame && a.level === b.level && a.near === b.near && a.visible === b.visible && a.upright === b.upright && a.distance === b.distance && a.pictured === b.pictured && a.page === b.page && a.capture === b.capture && a.used === b.used;

class Draft {
  readonly entries: Map<string, TierEntry>;
  active: string | undefined;
  held: string | undefined;
  parked: string[];
  moving: boolean;
  pending: TierState["pending"];
  private readonly from: TierState;

  constructor(from: TierState) {
    this.from = from;
    this.entries = new Map(from.entries);
    this.active = from.active;
    this.held = from.held;
    this.parked = [...from.parked];
    this.moving = from.moving;
    this.pending = from.pending;
  }

  get(id: string): TierEntry {
    return this.entries.get(id) ?? FRESH;
  }

  set(id: string, patch: Partial<TierEntry>): void {
    const before = this.get(id);
    const next = { ...before, ...patch };
    if (this.entries.has(id) && same(before, next)) return;
    this.entries.set(id, next);
  }

  done(): TierState {
    const unchanged =
      this.active === this.from.active &&
      this.held === this.from.held &&
      this.moving === this.from.moving &&
      this.pending === this.from.pending &&
      this.parked.length === this.from.parked.length &&
      this.parked.every((id, index) => this.from.parked[index] === id) &&
      this.entries.size === this.from.entries.size &&
      [...this.entries].every(([id, entry]) => this.from.entries.get(id) === entry);
    if (unchanged) return this.from;
    return { entries: this.entries, active: this.active, held: this.held, parked: this.parked, moving: this.moving, pending: this.pending };
  }
}

const dropFrame = (draft: Draft, id: string) => {
  draft.parked = draft.parked.filter((parked) => parked !== id);
  if (draft.entries.has(id)) draft.set(id, { frame: "none", capture: false, used: false });
};

const wantsPage = (entry: TierEntry): boolean => entry.pictured && entry.near && entry.level === "page";

const demote = (draft: Draft, id: string) => {
  draft.set(id, { frame: "demoting", capture: true });
  draft.parked = [id, ...draft.parked.filter((parked) => parked !== id)];
  while (draft.parked.length > TIER_BUDGETS.parked) {
    const oldest = draft.parked.pop()!;
    draft.set(oldest, { frame: "none", capture: false, used: false });
  }
};

const park = (draft: Draft, id: string) => {
  draft.set(id, { frame: "parked", capture: false });
};

const deactivate = (draft: Draft) => {
  const id = draft.active;
  if (id === undefined) return;
  draft.active = undefined;
  const entry = draft.get(id);
  if (entry.frame === "live" && !entry.used) demote(draft, id);
  else if (entry.frame === "live" || entry.frame === "warming") dropFrame(draft, id);
};

const dropWarming = (draft: Draft) => {
  for (const [id, entry] of draft.entries) if (entry.frame === "warming") draft.set(id, { frame: "none", used: false });
};

const shows = (entry: TierEntry): boolean => entry.visible && entry.upright;

const warm = (draft: Draft, id: string) => {
  dropWarming(draft);
  draft.set(id, { frame: "warming", used: false });
};

const activate = (draft: Draft, id: string, shown: boolean) => {
  if (draft.active === id) return;
  const frame = draft.get(id).frame;
  const kept = frame === "parked" || frame === "demoting";
  if (kept) draft.parked = draft.parked.filter((parked) => parked !== id);
  deactivate(draft);
  draft.active = id;
  if (kept) {
    draft.set(id, { frame: "live", capture: false });
    return;
  }
  if (shown || shows(draft.get(id))) warm(draft, id);
  else dropWarming(draft);
};

const warmWhenShown = (draft: Draft) => {
  const id = draft.active;
  if (id !== undefined && draft.entries.has(id) && draft.get(id).frame === "none" && shows(draft.get(id))) warm(draft, id);
};

const applyView = (draft: Draft, screens: ReadonlyArray<ViewScreen>) => {
  const seen = new Set<string>();
  for (const screen of screens) {
    seen.add(screen.id);
    const entry = draft.get(screen.id);
    const level = pictureLevel(screen.width, screen.dpr);
    const page = entry.page === "missing" ? "missing" : wantsPage({ ...entry, level, near: screen.near, pictured: screen.pictured }) ? (entry.page === "none" ? "queued" : entry.page) : "none";
    draft.set(screen.id, { level, near: screen.near, visible: screen.visible, upright: screen.upright, distance: screen.distance, pictured: screen.pictured, page });
    if (entry.frame === "warming" && !screen.upright && draft.held !== screen.id) draft.set(screen.id, { frame: "none", used: false });
  }
  for (const id of [...draft.entries.keys()]) if (!seen.has(id)) forget(draft, id);
  warmWhenShown(draft);
};

const LEVEL_RANK: Record<PictureLevel, number> = { tiny: 0, small: 1, page: 2 };

const applyPrediction = (draft: Draft, screens: ReadonlyArray<PredictedScreen>) => {
  for (const screen of screens) {
    if (!draft.entries.has(screen.id)) continue;
    const level = pictureLevel(screen.width, screen.dpr);
    if (LEVEL_RANK[level] > LEVEL_RANK[draft.get(screen.id).level]) draft.set(screen.id, { level });
  }
};

const forget = (draft: Draft, id: string) => {
  if (draft.active === id) draft.active = undefined;
  if (draft.held === id) draft.held = undefined;
  draft.parked = draft.parked.filter((parked) => parked !== id);
  draft.entries.delete(id);
};

const admitPages = (draft: Draft) => {
  let loading = 0;
  const queued: [string, TierEntry][] = [];
  for (const [id, entry] of draft.entries) {
    if (entry.page === "loading") loading++;
    else if (entry.page === "queued") queued.push([id, entry]);
  }
  queued.sort((a, b) => a[1].distance - b[1].distance);
  for (const [id] of queued) {
    if (loading >= TIER_BUDGETS.pageLoads) break;
    draft.set(id, { page: "loading" });
    loading++;
  }
};

const known = (draft: Draft, id: string) => draft.entries.has(id);

const parkWhenShown = (draft: Draft, id: string) => {
  const entry = draft.get(id);
  if (entry.frame === "demoting" && !entry.capture && !(wantsPage(entry) && (entry.page === "queued" || entry.page === "loading"))) park(draft, id);
};

export const reduceTiers = (state: TierState, event: TierEvent): TierState => {
  const draft = new Draft(state);
  switch (event.type) {
    case "view":
      if (draft.moving) draft.pending = event;
      else applyView(draft, event.screens);
      break;
    case "predict":
      if (draft.moving) applyPrediction(draft, event.screens);
      break;
    case "camera":
      draft.moving = event.moving;
      if (!event.moving && draft.pending !== undefined) {
        const pending = draft.pending;
        draft.pending = undefined;
        applyView(draft, pending.screens);
      }
      break;
    case "activate":
      if (draft.held === undefined) activate(draft, event.id, false);
      break;
    case "edited":
      if (draft.active === undefined && event.running) activate(draft, event.id, false);
      break;
    case "deactivate":
      if (draft.held === undefined) deactivate(draft);
      break;
    case "hold":
      draft.held = event.id;
      if (event.id !== undefined) activate(draft, event.id, true);
      break;
    case "ready":
      if (draft.active === event.id && draft.get(event.id).frame === "warming") draft.set(event.id, { frame: "live" });
      break;
    case "used":
      if (known(draft, event.id) && draft.get(event.id).frame !== "none") draft.set(event.id, { used: event.used });
      break;
    case "loadFailed":
      if (!known(draft, event.id)) break;
      if (draft.active === event.id) draft.active = undefined;
      dropFrame(draft, event.id);
      break;
    case "pageBuilt":
      if (draft.get(event.id).page === "loading") draft.set(event.id, { page: "built" });
      parkWhenShown(draft, event.id);
      break;
    case "pageMissing":
      if (!known(draft, event.id)) break;
      draft.set(event.id, { page: "missing" });
      parkWhenShown(draft, event.id);
      break;
    case "picture":
      if (known(draft, event.id)) draft.set(event.id, { page: !draft.moving && wantsPage(draft.get(event.id)) ? "queued" : "none" });
      break;
    case "captured":
      if (!known(draft, event.id)) break;
      draft.set(event.id, { capture: false });
      parkWhenShown(draft, event.id);
      break;
    case "captureFailed":
      if (!known(draft, event.id)) break;
      if (draft.get(event.id).frame === "demoting") park(draft, event.id);
      else draft.set(event.id, { capture: false });
      break;
    case "hidden":
      if (event.hidden) for (const id of [...draft.parked]) if (draft.get(id).frame === "parked") dropFrame(draft, id);
      break;
  }
  admitPages(draft);
  return draft.done();
};

export interface FrameChange {
  readonly id: string;
  readonly from: FrameState;
  readonly to: FrameState;
}

export const frameChanges = (before: TierState, after: TierState): FrameChange[] => {
  if (before === after) return [];
  const changes: FrameChange[] = [];
  const ids = new Set([...before.entries.keys(), ...after.entries.keys()]);
  for (const id of ids) {
    const from = before.entries.get(id)?.frame ?? "none";
    const to = after.entries.get(id)?.frame ?? "none";
    if (from !== to) changes.push({ id, from, to });
  }
  return changes;
};
