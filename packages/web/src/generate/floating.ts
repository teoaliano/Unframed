import type { Editor } from "tldraw";

export interface ScreenBox {
  readonly x: number;
  readonly y: number;
  readonly w: number;
  readonly h: number;
}

export interface CanvasRoom {
  readonly w: number;
  readonly h: number;
  readonly start?: number | undefined;
  readonly card?: ScreenBox | undefined;
  readonly panel?: ScreenBox | undefined;
}

export interface FloatingPlace {
  readonly left: number;
  readonly top: number;
  readonly side: "above" | "below" | "pinned";
}

const GAP = 12;
const MARGIN = 8;

export const placeFloating = (target: ScreenBox, size: { readonly w: number; readonly h: number }, canvas: CanvasRoom): FloatingPlace => {
  const centre = target.x + target.w / 2;
  const low = (canvas.start ?? 0) + MARGIN;
  const left = Math.min(Math.max(low, centre - size.w / 2), Math.max(low, canvas.w - MARGIN - size.w));
  const above = target.y - GAP - size.h;
  if (above >= MARGIN) {
    const clear = clearOfCard({ left, top: above }, size, canvas);
    if (clear.left === left && clear.top === above) return { ...clear, side: "above" };
  }
  const below = target.y + target.h + GAP;
  if (below + size.h <= canvas.h - MARGIN) return { ...clearOfCard({ left, top: below }, size, canvas), side: "below" };
  return { ...clearOfCard({ left, top: MARGIN }, size, canvas), side: "pinned" };
};

export const placeBeside = (target: ScreenBox, size: { readonly w: number; readonly h: number }, canvas: CanvasRoom): { readonly left: number; readonly top: number } => {
  const right = target.x + target.w + GAP;
  const leftSide = target.x - GAP - size.w;
  const low = (canvas.start ?? 0) + MARGIN;
  const wanted = right + size.w <= canvas.w - MARGIN ? right : leftSide >= low ? leftSide : canvas.w - MARGIN - size.w;
  const inside = (value: number, room: number, from: number) => Math.min(Math.max(from, value), Math.max(from, room - MARGIN));
  return clearOfCard({ left: inside(wanted, canvas.w - size.w, low), top: inside(target.y, canvas.h - size.h, MARGIN) }, size, canvas);
};

const overlapsBox = (place: { readonly left: number; readonly top: number }, size: { readonly w: number; readonly h: number }, box: ScreenBox): boolean =>
  place.left < box.x + box.w + MARGIN && place.left + size.w > box.x - MARGIN && place.top < box.y + box.h + MARGIN && place.top + size.h > box.y - MARGIN;

const clearOfCard = (place: { readonly left: number; readonly top: number }, size: { readonly w: number; readonly h: number }, canvas: CanvasRoom): { readonly left: number; readonly top: number } => {
  let at = place;
  const card = canvas.card;
  if (card && overlapsBox(at, size, card)) {
    const right = card.x + card.w + MARGIN;
    at = right + size.w <= canvas.w - MARGIN ? { left: right, top: at.top } : { left: at.left, top: card.y + card.h + MARGIN };
  }
  const panel = canvas.panel;
  if (panel && overlapsBox(at, size, panel)) {
    const left = panel.x - MARGIN - size.w;
    if (left >= MARGIN) at = { left, top: at.top };
  }
  return at;
};

export const canvasRoom = (editor: Editor): CanvasRoom => {
  const bounds = editor.getViewportScreenBounds();
  const container = editor.getContainer();
  const bar = container.querySelector<HTMLElement>("[data-unframed-toolbar]")?.getBoundingClientRect();
  const doc = container.ownerDocument;
  const band = [".unframed-chrome-left", ".unframed-tabs"]
    .map((selector) => doc.querySelector<HTMLElement>(selector)?.getBoundingClientRect())
    .filter((rect): rect is DOMRect => rect !== undefined && rect.width > 0);
  const panelRect = doc.querySelector<HTMLElement>("[data-unframed-design-panel]")?.getBoundingClientRect();
  const covered = [...doc.querySelectorAll<HTMLElement>("[data-slot='sidebar'], [data-slot='sidebar-panel'][data-state='open']")].reduce(
    (edge, element) => Math.max(edge, element.getBoundingClientRect().right - bounds.x),
    0,
  );
  const left = Math.min(...band.map((rect) => rect.left));
  const right = Math.max(...band.map((rect) => rect.right));
  const top = Math.min(...band.map((rect) => rect.top));
  const bottom = Math.max(...band.map((rect) => rect.bottom));
  return {
    w: bounds.w,
    h: bar ? Math.min(bounds.h, bar.top - bounds.y) : bounds.h,
    start: covered,
    card: band.length > 0 ? { x: left - bounds.x, y: top - bounds.y, w: right - left, h: bottom - top } : undefined,
    panel: panelRect === undefined ? undefined : { x: panelRect.left - bounds.x, y: panelRect.top - bounds.y, w: panelRect.width, h: panelRect.height },
  };
};
