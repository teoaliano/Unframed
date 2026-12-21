import { defaultDialValues, hiddenDials, mergeDialValues, normaliseDials, type DialSchema, type DialsAnnouncement } from "@unframed/domain";
import { createDialKit, createDialRoot, DialStore, type ControlMeta } from "dialkit/vanilla";
import "dialkit/vanilla/styles.css";
import { useEffect, useRef, useState } from "react";
import { useCanvasDoc } from "../canvas/doc.ts";
import { Tooltip, TooltipPopup } from "~/components/ui/tooltip";

const WRITE_DELAY_MS = 400;
const TIP_DELAY_MS = 400;

const LABELS = ".dialkit-slider-label, .dialkit-labeled-control-label, .dialkit-text-label, .dialkit-color-label, .dialkit-select-label, .dialkit-pad-label, .dialkit-image-label";

export interface DialChrome {
  readonly toolbar: HTMLElement;
  readonly below: HTMLElement;
  readonly values: () => Readonly<Record<string, unknown>>;
  readonly reset: () => void;
  readonly flush: () => void;
}

const bodyOf = (folder: Element): Element | null => folder.querySelector(":scope > .dialkit-folder-content > .dialkit-folder-inner");

const descriptionAt = (schema: DialSchema, path: string): string | undefined => {
  let level: DialSchema | undefined = schema;
  let entry: DialSchema[string] | undefined;
  for (const key of path.split(".")) {
    entry = level?.[key];
    level = entry?.kind === "folder" ? entry.of : undefined;
  }
  return entry?.description;
};

const describeControls = (body: Element | null, controls: ReadonlyArray<ControlMeta>, schema: DialSchema, rows: Map<string, HTMLElement>): number => {
  if (!body) return 0;
  let described = 0;
  for (const element of body.children) {
    const folder = element.classList.contains("dialkit-folder");
    const row = folder ? element.querySelector<HTMLElement>(":scope > .dialkit-folder-header > .dialkit-folder-header-top") : (element as HTMLElement);
    const label = folder ? row?.querySelector<HTMLElement>(".dialkit-folder-title") : element.querySelector<HTMLElement>(LABELS);
    const text = label?.textContent?.trim();
    const control = text === undefined ? undefined : controls.find((each) => each.label === text && (each.type === "folder") === folder);
    if (!row || !label || !control) continue;
    rows.set(control.path, element as HTMLElement);
    row.dataset.unframedRow = "";
    label.dataset.unframedLabel = "";
    const description = descriptionAt(schema, control.path);
    if (description !== undefined) {
      row.dataset.unframedDescription = description;
      (folder ? row : (label.closest("[role], button, label") ?? row)).setAttribute("aria-description", description);
      described += 1;
    }
    if (folder) described += describeControls(bodyOf(element), control.children ?? [], schema, rows);
  }
  return described;
};

const markTitle = (target: HTMLElement) => {
  const row = target.querySelector<HTMLElement>(".dialkit-folder-root > .dialkit-folder-header > .dialkit-folder-header-top");
  const title = row?.querySelector<HTMLElement>(".dialkit-folder-title");
  if (!row || !title) return;
  row.dataset.unframedRow = "";
  title.dataset.unframedLabel = "";
};

const cutLabel = (row: HTMLElement): string | undefined => {
  const label = row.querySelector<HTMLElement>("[data-unframed-label]");
  return label && label.scrollWidth > label.clientWidth ? label.textContent?.trim() || undefined : undefined;
};

const showControls = (rows: ReadonlyMap<string, HTMLElement>, schema: DialSchema, values: unknown) => {
  const hidden = new Set(hiddenDials(schema, values));
  for (const [path, element] of rows) element.style.display = hidden.has(path) ? "none" : "";
};

const withChrome = (target: HTMLElement): Pick<DialChrome, "toolbar" | "below"> | undefined => {
  const toolbar = target.querySelector<HTMLElement>(".dialkit-panel-toolbar");
  const header = toolbar?.closest(".dialkit-panel-header");
  if (!toolbar || !header) return undefined;
  toolbar.querySelector<HTMLElement>(".dialkit-toolbar-primary")?.style.setProperty("display", "none");
  const slot = document.createElement("div");
  slot.dataset.dialToolbar = "";
  slot.style.display = "contents";
  toolbar.append(slot);
  const below = document.createElement("div");
  below.dataset.dialBelowHeader = "";
  header.after(below);
  return { toolbar: slot, below };
};

interface DialControlsProps {
  readonly shapeId: string;
  readonly announcement: DialsAnnouncement;
  readonly saved: Readonly<Record<string, unknown>> | undefined;
  readonly post: (values: unknown) => void;
  readonly onWrite?: (values: Readonly<Record<string, unknown>>) => void;
  readonly onChrome?: (chrome: DialChrome | undefined) => void;
  readonly onChanged?: (changed: boolean) => void;
}

export const DialControls = ({ shapeId, announcement, saved, post, onWrite, onChrome, onChanged }: DialControlsProps) => {
  const chromeTo = useRef(onChrome);
  chromeTo.current = onChrome;
  const changedTo = useRef(onChanged);
  changedTo.current = onChanged;
  const [tip, setTip] = useState<{ readonly anchor: { getBoundingClientRect(): DOMRect }; readonly name: string | undefined; readonly text: string | undefined }>();
  const doc = useCanvasDoc();
  const writtenTo = useRef(onWrite);
  writtenTo.current = onWrite;
  const host = useRef<HTMLDivElement>(null);
  const savedNow = useRef(saved);
  savedNow.current = saved;
  const postNow = useRef(post);
  postNow.current = post;
  const announced = JSON.stringify([announcement.name, announcement.config, announcement.descriptions ?? null, announcement.conditions ?? null]);
  const latest = useRef(announcement);
  latest.current = announcement;
  const pending = useRef<Record<string, unknown> | undefined>(undefined);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);

  const write = () => {
    clearTimeout(timer.current);
    const values = pending.current;
    pending.current = undefined;
    const shape = values === undefined ? undefined : doc.shape(shapeId);
    if (!shape || values === undefined) return;
    writtenTo.current?.(values);
    savedNow.current = values;
    doc.update(shapeId, { dials: values }, "tune parameters");
  };
  const writeNow = useRef(write);
  writeNow.current = write;

  useEffect(() => () => writeNow.current(), []);

  useEffect(() => {
    const target = host.current;
    const current = latest.current;
    const normalised = normaliseDials(current.config, current.descriptions, current.conditions);
    if (!target || !normalised.ok) return;
    const name = current.name === "" ? "Parameters" : current.name;
    const scheme = () => (document.documentElement.getAttribute("data-unframed-theme") === "dark" ? "dark" : "light");
    const root = createDialRoot({ target, mode: "inline", theme: scheme(), productionEnabled: true, defaultOpen: true });
    const follow = new MutationObserver(() => {
      root.element.dataset.theme = scheme();
    });
    follow.observe(document.documentElement, { attributes: true, attributeFilter: ["data-unframed-theme"] });
    const kit = createDialKit(name, normalised.dialkit as Parameters<typeof createDialKit>[1], { id: `unframed-${name}` });
    const merged = mergeDialValues(normalised.schema, savedNow.current ?? null);
    for (const [key, value] of Object.entries(merged)) {
      try {
        kit.setValues({ [key]: value } as Parameters<typeof kit.setValues>[0]);
      } catch {
      }
    }
    const rows = new Map<string, HTMLElement>();
    const described = describeControls(
      target.querySelector(".dialkit-folder-root > .dialkit-folder-content > .dialkit-folder-inner"),
      DialStore.getPanel(kit.id)?.controls ?? [],
      normalised.schema,
      rows,
    );
    target.dataset.described = String(described);
    markTitle(target);
    showControls(rows, normalised.schema, merged);
    const declared = JSON.stringify(defaultDialValues(normalised.schema));
    const report = (values: unknown) => changedTo.current?.(JSON.stringify(mergeDialValues(normalised.schema, values)) !== declared);
    report(merged);
    const chrome = withChrome(target);
    const shapeDials = () => (doc.shape(shapeId)?.props as { dials?: unknown } | undefined)?.dials ?? null;
    if (chrome) chromeTo.current?.({ ...chrome, values: () => pending.current ?? mergeDialValues(normalised.schema, shapeDials()), reset: () => kit.resetValues(), flush: () => writeNow.current() });
    let row: HTMLElement | undefined;
    let shown: HTMLElement | undefined;
    let waiting: ReturnType<typeof setTimeout> | undefined;
    const hide = () => {
      clearTimeout(waiting);
      waiting = undefined;
      shown = undefined;
      setTip(undefined);
    };
    const leave = () => {
      row = undefined;
      hide();
    };
    const overLabel = (event: PointerEvent): boolean => {
      const box = row?.querySelector("[data-unframed-label]")?.getBoundingClientRect();
      return box !== undefined && event.clientX >= box.left && event.clientX <= box.right && event.clientY >= box.top && event.clientY <= box.bottom;
    };
    const track = (event: PointerEvent) => {
      if (!row) return;
      if (event.buttons !== 0 || !overLabel(event)) return hide();
      if (shown === row || waiting !== undefined) return;
      const at = row;
      waiting = setTimeout(() => {
        waiting = undefined;
        shown = at;
        const panel = target.getBoundingClientRect();
        const line = at.getBoundingClientRect();
        const name = cutLabel(at);
        const text = at.dataset.unframedDescription;
        if (name === undefined && text === undefined) return;
        setTip({ anchor: { getBoundingClientRect: () => new DOMRect(panel.left, line.top, panel.width, line.height) }, name, text });
      }, TIP_DELAY_MS);
    };
    const over = (event: PointerEvent) => {
      const next = event.target instanceof Element ? (event.target.closest<HTMLElement>("[data-unframed-row]") ?? undefined) : undefined;
      if (next !== row) {
        leave();
        row = next;
      }
      track(event);
    };
    const move = (event: PointerEvent) => {
      if (row) track(event);
    };
    target.addEventListener("pointerover", over, true);
    target.addEventListener("pointermove", move, true);
    target.addEventListener("pointerleave", leave);
    target.addEventListener("pointerdown", hide, true);
    const stop = kit.subscribe((values) => {
      showControls(rows, normalised.schema, values);
      report(values);
      postNow.current(values);
      pending.current = values as Record<string, unknown>;
      clearTimeout(timer.current);
      timer.current = setTimeout(() => writeNow.current(), WRITE_DELAY_MS);
    }, false);
    return () => {
      target.removeEventListener("pointerover", over, true);
      target.removeEventListener("pointermove", move, true);
      target.removeEventListener("pointerleave", leave);
      target.removeEventListener("pointerdown", hide, true);
      leave();
      if (chrome) chromeTo.current?.(undefined);
      changedTo.current?.(false);
      chrome?.below.remove();
      follow.disconnect();
      stop();
      writeNow.current();
      kit.destroy();
      root.destroy();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- keyed on the announced text, which the effect reads through `latest`
  }, [announced]);

  return (
    <>
      <div ref={host} data-testid="artifact-dials" />
      <Tooltip open={tip !== undefined}>
        {tip && (
          <TooltipPopup anchor={tip.anchor} side="left" sideOffset={8} data-testid="parameter-description">
            {tip.name !== undefined && <div data-testid="parameter-name">{tip.name}</div>}
            {tip.text !== undefined && <div>{tip.text}</div>}
          </TooltipPopup>
        )}
      </Tooltip>
    </>
  );
};
