import type { ScreenShapeProps, ScreenStep } from "@unframed/contracts";
import { DEMOTE_WAIT_MS, followNavigation, listening, newRecording, recordStep, type Recording, frameProgress, LIVE_UPLOAD_GAP_MS, pictureKeyOf, PROGRESS_SHOW_AFTER_MS, sameIds, SCREEN_APPEARANCE_KEY, type TierState } from "@unframed/domain";
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode, type RefObject } from "react";
import { atom, computed, react, useValue, type Atom, type Editor } from "tldraw";
import { captureFits, lostOf } from "@unframed/domain";
import { perProject } from "../project/perProject.ts";
import type { StoreOwner } from "../canvas/doc.ts";
import { CanvasProjectContext, useEngine } from "../context.ts";
import { isDeviceClient } from "../deviceMode.ts";
import { useFeature } from "../features.ts";
import { screenPropsOf } from "./BranchChip.tsx";
import { installFocusDemand, installFramesDemand } from "./demand.ts";
import { ScreenProgressBadge, ScreenStateNote, useScreenFrame, type FramePost, type FrameStatus, type PageSnapshotMessage, type ScreenEditHooks } from "./ScreenView.tsx";
import { notePictureLost } from "./pictureLost.ts";
import { notePictureTooBig, repositoryState } from "./store.ts";
import { dispatchTier, forgetTiers, screenCanvasOf, tierEntry, tiersOf, watchTierVisibility } from "./tiers.ts";
import { recordActivity } from "../activity.ts";

interface ScreenSlot {
  readonly element: RefObject<HTMLElement | null>;
  readonly clip: () => { readonly rect: DOMRect; readonly outline?: ReadonlyArray<{ readonly x: number; readonly y: number }> } | null;
  readonly upright?: () => boolean;
  readonly owner: StoreOwner;
  readonly props: ScreenShapeProps;
  readonly interactive: boolean;
  readonly editor: boolean;
  readonly write: (next: ScreenShapeProps) => void;
  readonly edit?: ScreenEditHooks | undefined;
  readonly overlay?: ReactNode;
}

interface PoolEntry {
  readonly slots: Atom<ReadonlyArray<{ readonly token: object; readonly slot: ScreenSlot }>>;
  readonly status: Atom<FrameStatus>;
  readonly shown: Atom<boolean>;
  readonly resets: Atom<number>;
  readonly page: Atom<string | undefined>;
  readonly last: { current: ScreenSlot };
}

const NOT_LOADED: FrameStatus = { live: false, painted: false, settled: false, failed: false };

const pools = perProject<ReadonlyMap<string, PoolEntry>>("screen frames", () => new Map());

const poolOf = pools.of;

const entryOf = (project: string, shapeId: string, slot: ScreenSlot): PoolEntry =>
  poolOf(project).get().get(shapeId) ?? { slots: atom(`screen slots ${shapeId}`, []), status: atom(`screen status ${shapeId}`, NOT_LOADED), shown: atom(`screen shown ${shapeId}`, false), resets: atom(`screen resets ${shapeId}`, 0), page: atom(`screen page ${shapeId}`, undefined), last: { current: slot } };

const register = (project: string, shapeId: string, entry: PoolEntry): void => {
  const pool = poolOf(project);
  if (pool.get().get(shapeId) !== entry) pool.update((entries) => new Map(entries).set(shapeId, entry));
};

export const forgetScreenFrame = (project: string, shapeId: string): void => {
  const pool = pools.get(project);
  if (pool === undefined || !pool.get().has(shapeId)) return;
  pool.update((entries) => {
    const next = new Map(entries);
    next.delete(shapeId);
    return next;
  });
};

export const resetScreen = (project: string, shapeId: string): void => {
  pools.get(project)?.get().get(shapeId)?.resets.update((count) => count + 1);
};

const recordings = perProject<ReadonlyMap<string, Recording>>("screen recordings", () => new Map());

export const recordingOf = (project: string, shapeId: string): Recording | undefined => recordings.of(project).get().get(shapeId);

export const startRecording = (project: string, shapeId: string, existing: number): void => {
  recordings.of(project).update((now) => new Map(now).set(shapeId, newRecording(existing)));
  recordActivity("screen.record.start", { project, shape: shapeId, existing });
  resetScreen(project, shapeId);
};

export const stopRecording = (project: string, shapeId: string): void => {
  const now = recordings.of(project).get();
  if (!now.has(shapeId)) return;
  const next = new Map(now);
  next.delete(shapeId);
  recordings.of(project).set(next);
  recordActivity("screen.record.stop", { project, shape: shapeId });
  resetScreen(project, shapeId);
};

const noteListening = (project: string, shapeId: string): void => {
  const recording = recordings.of(project).get().get(shapeId);
  if (recording === undefined || recording.listening) return;
  recordActivity("screen.record.listening", { project, shape: shapeId });
  recordings.of(project).update((now) => new Map(now).set(shapeId, listening(recording)));
};

const noteRecorded = (project: string, shapeId: string, step: ScreenStep): void => {
  const recording = recordings.of(project).get().get(shapeId);
  if (recording === undefined) return;
  const next = recordStep(recording, step);
  recordActivity("screen.record.step", { project, shape: shapeId, step, kept: next.steps.length > recording.steps.length });
  recordings.of(project).update((now) => new Map(now).set(shapeId, next));
};

export const keepablePage = (project: string, shapeId: string, props: ScreenShapeProps | undefined): string | undefined => {
  const page = poolOf(project).get().get(shapeId)?.page.get();
  return props === undefined || page === undefined ? undefined : followNavigation(props, page)?.route;
};

export const keepScreenPage = (project: string, shapeId: string): void => {
  const entry = pools.get(project)?.get().get(shapeId);
  const page = entry?.page.get();
  if (entry === undefined || page === undefined) return;
  const slot = slotOf(entry);
  const props = screenPropsOf(slot.owner, shapeId);
  const next = props === undefined ? undefined : followNavigation(props, page);
  if (next !== undefined) slot.write(next);
};

export const pruneScreenFrames = (project: string, shapeIds: ReadonlySet<string>): void => {
  const pool = pools.get(project);
  if (pool === undefined || [...pool.get().keys()].every((shapeId) => shapeIds.has(shapeId))) return;
  pool.update((entries) => new Map([...entries].filter(([shapeId]) => shapeIds.has(shapeId))));
};

const activeSlot = (slots: ReadonlyArray<{ readonly slot: ScreenSlot }>): ScreenSlot | undefined => (slots.find((each) => each.slot.editor) ?? slots[0])?.slot;

const slotOf = (entry: PoolEntry): ScreenSlot => activeSlot(entry.slots.get()) ?? entry.last.current;

const upright = (slot: ScreenSlot): boolean => slot.upright?.() !== false;

export const useScreenSlot = (project: string, shapeId: string, slot: ScreenSlot): FrameStatus & { readonly revealed: boolean } => {
  const [token] = useState(() => ({}));
  const entry = useMemo(() => entryOf(project, shapeId, slot), [project, shapeId]);
  useLayoutEffect(() => {
    register(project, shapeId, entry);
    entry.slots.update((slots) => {
      const at = slots.findIndex((each) => each.token === token);
      if (at === -1) return [...slots, { token, slot }];
      const next = [...slots];
      next[at] = { token, slot };
      return next;
    });
  });
  useLayoutEffect(
    () => () => {
      entry.slots.update((slots) => slots.filter((each) => each.token !== token));
    },
    [entry, token],
  );
  const status = useValue("screen frame status", () => entry.status.get(), [entry]);
  const revealed = useValue("screen frame revealed", () => entry.status.get().settled && upright(slot) && entry.shown.get(), [entry, slot.upright]);
  return { ...status, revealed };
};

const PooledScreen = ({ project, shapeId, entry, host }: { readonly project: string; readonly shapeId: string; readonly entry: PoolEntry; readonly host: (shapeId: string, element: HTMLDivElement | null) => void }) => {
  const slot = useValue("screen slot", () => activeSlot(entry.slots.get()), [entry]);
  if (slot !== undefined) entry.last.current = slot;
  const shown = slot ?? entry.last.current;
  const wanted = slot?.interactive === true;
  const resets = useValue("screen resets", () => entry.resets.get(), [entry]);
  const engine = useEngine();
  const tier = useValue("screen frame tier", () => tiersOf(project).get().entries.get(shapeId), [project, shapeId]);
  const parked = tier?.frame === "parked";
  const demoting = tier?.frame === "demoting";
  const self = useRef<HTMLDivElement | null>(null);
  const post = useRef<FramePost | undefined>(undefined);
  const sent = useRef<string | undefined>(undefined);
  const finals = useRef(0);
  const uploadedAt = useRef(-Infinity);
  const held = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  useEffect(() => () => clearTimeout(held.current), []);
  const [landed, setLanded] = useState<{ readonly key: string | null } | undefined>(undefined);
  const recording = useValue("screen recording", () => recordings.of(project).get().has(shapeId), [project, shapeId]);
  const reloaded = useRef(false);
  const outdated = useRef(false);
  useEffect(() => {
    reloaded.current = false;
    outdated.current = recording;
    post.current?.({ type: "unframed:screen:record", on: recording });
  }, [recording]);
  const capture = (snapshot: PageSnapshotMessage | null, final: boolean, restless: boolean) => {
    if (tierEntry(project, shapeId)?.used === true) return;
    if (snapshot === null) {
      dispatchTier(project, { type: "captureFailed", id: shapeId });
      return;
    }
    const kept = pictureKeyOf(shown.props);
    if (restless && kept !== undefined) {
      if (final) {
        recordActivity("screen.capture.kept", { project, shape: shapeId, picture: kept, reason: "the page was still moving" });
        ++finals.current;
        setLanded({ key: kept });
      }
      return;
    }
    if (!final && typeof snapshot.digest === "string" && sent.current === snapshot.digest) return;
    sent.current = typeof snapshot.digest === "string" ? snapshot.digest : undefined;
    const upload = () => {
      uploadedAt.current = Date.now();
      return engine.call("screens.capture", { project, shape: shapeId, w: snapshot.w, h: snapshot.h, html: snapshot.html, parts: [...snapshot.parts], lost: lostOf(snapshot.lost) }).then((answer) => {
        notePictureLost(project, answer.key, answer.lost);
        return answer;
      });
    };
    clearTimeout(held.current);
    held.current = undefined;
    if (!final) {
      const send = () => {
        if (tierEntry(project, shapeId)?.used !== true && captureFits(snapshot.html, snapshot.parts)) upload().catch(() => undefined);
      };
      const wait = uploadedAt.current + LIVE_UPLOAD_GAP_MS - Date.now();
      if (wait > 0) held.current = setTimeout(send, wait);
      else send();
      return;
    }
    if (!captureFits(snapshot.html, snapshot.parts)) {
      recordActivity("screen.capture.tooBig", { project, shape: shapeId });
      notePictureTooBig(project, shapeId, true);
      dispatchTier(project, { type: "captureFailed", id: shapeId });
      return;
    }
    const stored = upload();
    const seq = ++finals.current;
    setLanded(undefined);
    stored.then(
      ({ key }) => {
        notePictureTooBig(project, shapeId, false);
        if (seq === finals.current) setLanded({ key });
      },
      () => dispatchTier(project, { type: "captureFailed", id: shapeId }),
    );
  };
  const shownKey = pictureKeyOf(shown.props);
  useEffect(() => {
    if (landed === undefined || (landed.key !== null && landed.key !== shownKey)) return;
    const frame = requestAnimationFrame(() => {
      setLanded(undefined);
      dispatchTier(project, { type: "captured", id: shapeId });
    });
    return () => cancelAnimationFrame(frame);
  }, [landed, shownKey, project, shapeId]);
  const frame = useScreenFrame({
    owner: shown.owner,
    project,
    shapeId,
    props: shown.props,
    interactive: wanted,
    resets,
    edit: slot?.edit,
    parked,
    onReady: () => {
      dispatchTier(project, { type: "ready", id: shapeId });
      if (recordingOf(project, shapeId) === undefined || outdated.current) return;
      reloaded.current = true;
      post.current?.({ type: "unframed:screen:record", on: true });
    },
    onRecorded: (step) => noteRecorded(project, shapeId, step),
    onRecording: (on) => {
      if (on && reloaded.current) noteListening(project, shapeId);
    },
    onSnapshot: capture,
    onPost: (next) => {
      post.current = next;
      if (next !== undefined) outdated.current = false;
    },
    onPage: (route) => entry.page.set(route),
    onUsed: (used) => dispatchTier(project, { type: "used", id: shapeId, used }),
  });
  const interactive = wanted && frame.status.settled;
  const progress = parked || demoting ? undefined : frameProgress(frame.status);
  const waiting = progress !== undefined;
  const [overdue, setOverdue] = useState(false);
  useEffect(() => {
    setOverdue(false);
    if (!waiting) return;
    const timer = setTimeout(() => setOverdue(true), PROGRESS_SHOW_AFTER_MS);
    return () => clearTimeout(timer);
  }, [waiting]);
  useEffect(() => {
    if (interactive) return;
    const inside = () => {
      const focused = document.activeElement;
      return focused instanceof HTMLElement && self.current?.contains(focused) === true ? focused : undefined;
    };
    const focused = document.activeElement;
    let outside = focused instanceof HTMLElement && self.current?.contains(focused) !== true ? focused : undefined;
    inside()?.blur();
    const reclaim = () => {
      const taken = inside();
      if (taken === undefined) return;
      if (outside?.isConnected === true) outside.focus({ preventScroll: true });
      else taken.blur();
    };
    const onFocusIn = (event: FocusEvent) => {
      if (event.target instanceof HTMLElement && self.current?.contains(event.target) !== true) outside = event.target;
    };
    const onFocusOut = () => setTimeout(reclaim);
    window.addEventListener("blur", reclaim);
    document.addEventListener("focusin", onFocusIn, true);
    document.addEventListener("focusout", onFocusOut, true);
    return () => {
      window.removeEventListener("blur", reclaim);
      document.removeEventListener("focusin", onFocusIn, true);
      document.removeEventListener("focusout", onFocusOut, true);
    };
  }, [interactive]);
  const watching = tier?.frame === "live" && tier.used !== true && frame.status.painted;
  useEffect(() => {
    if (frame.status.painted) post.current?.({ type: "unframed:snapshot:watch", on: watching });
  }, [watching, frame.status.painted]);
  const wantsCapture = tier?.capture === true;
  useEffect(() => {
    if (!wantsCapture) return;
    const bridged = repositoryState(project).bridges.get().get(shapeId) !== false;
    if (post.current === undefined || !bridged) {
      dispatchTier(project, { type: "captureFailed", id: shapeId });
      return;
    }
    post.current({ type: "unframed:snapshot:take" });
  }, [wantsCapture, project, shapeId]);
  useEffect(() => {
    if (!demoting) return;
    const timer = setTimeout(() => dispatchTier(project, { type: "captureFailed", id: shapeId }), DEMOTE_WAIT_MS);
    return () => clearTimeout(timer);
  }, [demoting, project, shapeId]);
  useLayoutEffect(() => {
    const current = entry.status.get();
    if (current.live !== frame.status.live || current.painted !== frame.status.painted || current.settled !== frame.status.settled || current.failed !== frame.status.failed) entry.status.set(frame.status);
  });
  useEffect(
    () => () => {
      entry.status.set(NOT_LOADED);
      entry.shown.set(false);
    },
    [entry],
  );
  return (
    <div
      ref={(element) => {
        self.current = element;
        host(shapeId, element);
      }}
      className="absolute top-0 left-0 overflow-clip"
      data-screen-of={shapeId}
      data-parked={parked ? "true" : undefined}
      data-painted={frame.status.painted ? "true" : undefined}
      style={{ visibility: "hidden", contentVisibility: parked ? "hidden" : "visible", transformOrigin: "0 0", pointerEvents: wanted ? "auto" : "none" }}
    >
      <div className="absolute inset-0" inert={!interactive} style={{ opacity: frame.status.settled ? 1 : 0 }}>
        {frame.content}
      </div>
      {frame.failure}
      {progress !== undefined && overdue && <ScreenProgressBadge label={progress} testId="screen-loading" />}
      <ScreenStateNote project={project} shapeId={shapeId} live={frame.status.live} />
      {slot?.overlay}
    </div>
  );
};

const SETTLE_FRAMES = 20;

const WAKE_EVENTS = ["resize", "wheel", "scroll", "transitionrun", "animationstart"] as const;

const place = (layer: HTMLElement, hosts: ReadonlyMap<string, HTMLDivElement>, entries: ReadonlyMap<string, PoolEntry>, placed: Map<HTMLElement, string>): boolean => {
  let origin: DOMRect | undefined;
  const writes: Array<() => void> = [];
  for (const [shapeId, host] of hosts) {
    const entry = entries.get(shapeId);
    const slot = activeSlot(entry?.slots.get() ?? []);
    const element = slot?.element.current;
    if (slot === undefined || !element || element.offsetWidth === 0 || host.dataset.parked === "true" || !upright(slot)) {
      if (host.style.visibility !== "hidden")
        writes.push(() => {
          host.style.visibility = "hidden";
        });
      entry?.shown.set(false);
      placed.delete(host);
      continue;
    }
    origin ??= layer.getBoundingClientRect();
    const rect = element.getBoundingClientRect();
    const clipped = slot.clip();
    const clip = clipped?.rect ?? origin;
    const w = slot.editor ? element.offsetWidth : Math.max(1, Math.round(slot.props.w));
    const h = slot.editor ? element.offsetHeight : Math.max(1, Math.round(slot.props.h));
    const scale = { x: rect.width / w, y: rect.height / h };
    const inset = {
      top: Math.max(0, clip.top - rect.top) / scale.y,
      left: Math.max(0, clip.left - rect.left) / scale.x,
      bottom: Math.max(0, rect.bottom - clip.bottom) / scale.y,
      right: Math.max(0, rect.right - clip.right) / scale.x,
    };
    const visible = inset.top + inset.bottom < h && inset.left + inset.right < w;
    const at = { x: rect.left - origin.left, y: rect.top - origin.top };
    const outline = clipped?.outline;
    const clipPath =
      outline === undefined
        ? `inset(${inset.top}px ${inset.right}px ${inset.bottom}px ${inset.left}px)`
        : `polygon(${outline.map((point) => `${(point.x - rect.left) / scale.x}px ${(point.y - rect.top) / scale.y}px`).join(", ")})`;
    const key = `${w} ${h} ${at.x} ${at.y} ${scale.x} ${scale.y} ${clipPath} ${visible}`;
    if (placed.get(host) === key && host.style.visibility === (visible ? "visible" : "hidden")) {
      entry?.shown.set(visible);
      continue;
    }
    placed.set(host, key);
    writes.push(() => {
      host.style.width = `${w}px`;
      host.style.height = `${h}px`;
      host.style.transform = `translate(${at.x}px, ${at.y}px) scale(${scale.x}, ${scale.y})`;
      host.style.clipPath = clipPath;
      host.style.setProperty("--screen-scale", String(scale.x));
      host.style.visibility = visible ? "visible" : "hidden";
      entry?.shown.set(visible);
    });
  }
  for (const write of writes) write();
  return writes.length > 0;
};

const hideTurned = (hosts: ReadonlyMap<string, HTMLDivElement>, entries: ReadonlyMap<string, PoolEntry>, placed: Map<HTMLElement, string>): void => {
  for (const [shapeId, host] of hosts) {
    const entry = entries.get(shapeId);
    const slot = activeSlot(entry?.slots.get() ?? []);
    if (slot === undefined || upright(slot) || host.style.visibility === "hidden") continue;
    host.style.visibility = "hidden";
    entry?.shown.set(false);
    placed.delete(host);
  }
};

const readPlacement = (editor: Editor): void => {
  editor.getCamera();
  editor.getViewportScreenBounds();
  for (const shape of editor.getCurrentPageShapes()) {
    if (shape.type !== "screen") continue;
    editor.getShapePageBounds(shape.id);
    editor.getShapeMask(shape.id);
  }
};

export const shownFrames = (project: string): string[] => {
  const framed = tiersOf(project).get().entries;
  return [...poolOf(project).get()].flatMap(([shapeId, entry]) => {
    const frame = framed.get(shapeId)?.frame ?? "none";
    const slot = activeSlot(entry.slots.get());
    return frame !== "none" && frame !== "parked" && entry.status.get().settled && slot?.editor === false && upright(slot) ? [shapeId] : [];
  });
};

const framedIds = (pool: Atom<ReadonlyMap<string, PoolEntry>>, tiers: Atom<TierState>): string[] => {
  const framed = tiers.get().entries;
  return [...pool.get().keys()].filter((shapeId) => (framed.get(shapeId)?.frame ?? "none") !== "none");
};

const ProjectFrames = ({ project }: { readonly project: string }) => {
  const engine = useEngine();
  const pool = poolOf(project);
  const tiers = tiersOf(project);
  const framedList = useMemo(() => computed("screen frames", () => framedIds(pool, tiers), { isEqual: sameIds }), [pool, tiers]);
  const framed = useValue(framedList);
  const entries = framed.flatMap((shapeId) => {
    const entry = pool.get().get(shapeId);
    return entry === undefined ? [] : [[shapeId, entry] as const];
  });
  const editing = useValue("screen frames editing", () => [...pool.get().values()].some((entry) => activeSlot(entry.slots.get())?.editor === true), [pool]);
  const layer = useRef<HTMLDivElement>(null);
  const hosts = useRef(new Map<string, HTMLDivElement>());
  const host = (shapeId: string, element: HTMLDivElement | null) => {
    if (element === null) hosts.current.delete(shapeId);
    else hosts.current.set(shapeId, element);
  };
  const placing = entries.length > 0;
  useEffect(() => {
    if (!placing) return;
    const placed = new Map<HTMLElement, string>();
    let frame: number | undefined;
    let quiet = 0;
    const tick = () => {
      frame = undefined;
      quiet = layer.current !== null && place(layer.current, hosts.current, pool.get(), placed) ? 0 : quiet + 1;
      if (quiet < SETTLE_FRAMES) frame = requestAnimationFrame(tick);
    };
    const wake = () => {
      quiet = 0;
      frame ??= requestAnimationFrame(tick);
    };
    const stop = react("screen placement", () => {
      const editor = screenCanvasOf(project).get();
      if (editor !== undefined) readPlacement(editor);
      tiers.get();
      for (const entry of pool.get().values()) entry.slots.get();
      hideTurned(hosts.current, pool.get(), placed);
      wake();
    });
    for (const name of WAKE_EVENTS) window.addEventListener(name, wake, { capture: true, passive: true });
    return () => {
      stop();
      for (const name of WAKE_EVENTS) window.removeEventListener(name, wake, { capture: true });
      if (frame !== undefined) cancelAnimationFrame(frame);
    };
  }, [project, pool, tiers, placing]);
  useEffect(
    () =>
      installFramesDemand(engine, project, () => {
        const entries = pool.get();
        return framedIds(pool, tiers).flatMap((shapeId) => {
          const entry = entries.get(shapeId);
          return entry === undefined ? [] : [slotOf(entry).props.instance];
        });
      }),
    [engine, project, pool, tiers],
  );
  useEffect(
    () =>
      installFocusDemand(engine, project, () => {
        const active = tiers.get().active;
        const entry = active === undefined ? undefined : pool.get().get(active);
        return entry === undefined ? undefined : slotOf(entry).props.instance;
      }),
    [engine, project, pool, tiers],
  );
  useEffect(() => watchTierVisibility(project), [project]);
  useEffect(() => {
    const drop = pools.keep(project, pool);
    return () => {
      drop();
      forgetTiers(project);
    };
  }, [project, pool]);
  return (
    <CanvasProjectContext.Provider value={project}>
      <div ref={layer} className={`pointer-events-none absolute inset-0 overflow-clip ${editing ? "z-[701]" : ""}`} data-screen-frames={project}>
        {entries.map(([shapeId, entry]) => (
          <PooledScreen key={shapeId} project={project} shapeId={shapeId} entry={entry} host={host} />
        ))}
      </div>
    </CanvasProjectContext.Provider>
  );
};

const ReportAppearance = () => {
  const engine = useEngine();
  useEffect(() => {
    const query = window.matchMedia("(prefers-color-scheme: dark)");
    const report = (trigger: string) => {
      const value = query.matches ? "dark" : "light";
      recordActivity("screen.appearance.report", { value, trigger });
      void engine.call("preferences.set", { key: SCREEN_APPEARANCE_KEY, value }).catch(() => undefined);
    };
    const changed = () => report("change");
    const focused = () => report("focus");
    const shown = () => {
      if (document.visibilityState === "visible") report("shown");
    };
    report("open");
    query.addEventListener("change", changed);
    window.addEventListener("focus", focused);
    document.addEventListener("visibilitychange", shown);
    return () => {
      query.removeEventListener("change", changed);
      window.removeEventListener("focus", focused);
      document.removeEventListener("visibilitychange", shown);
    };
  }, [engine]);
  return null;
};

export const ScreenFrames = ({ projects }: { readonly projects: ReadonlyArray<string> }) => {
  const repositories = useFeature("repositories");
  if (!repositories || isDeviceClient()) return null;
  return (
    <>
      {projects.length > 0 && <ReportAppearance />}
      {projects.map((project) => (
        <ProjectFrames key={project} project={project} />
      ))}
    </>
  );
};
