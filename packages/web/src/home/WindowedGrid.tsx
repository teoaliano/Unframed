import { useLayoutEffect, useRef, useState, type CSSProperties, type ReactElement, type ReactNode, type RefObject } from "react";

export const WINDOW_FROM = 200;

const OVERSCAN_ROWS = 2;
const FIRST_ROWS = 3;

interface Pin {
  readonly index: number;
  readonly top: number;
}

interface View {
  readonly columns: number;
  readonly first: number;
  readonly last: number;
  readonly before: number;
  readonly after: number;
  readonly pins: ReadonlyArray<Pin>;
}

const firstView = (columns: number): View => ({ columns, first: 0, last: FIRST_ROWS, before: 0, after: 0, pins: [] });

const samePins = (a: ReadonlyArray<Pin>, b: ReadonlyArray<Pin>) => a.length === b.length && a.every((pin, at) => pin.index === b[at]!.index && pin.top === b[at]!.top);

export const WindowedGrid = ({
  count,
  render,
  pinned,
  scroller,
  className,
  children,
}: {
  readonly count: number;
  readonly render: (index: number, style?: CSSProperties) => ReactElement;
  readonly pinned: ReadonlyArray<number>;
  readonly scroller: RefObject<HTMLElement | null>;
  readonly className: string;
  readonly children?: ReactNode;
}) => {
  const grid = useRef<HTMLDivElement>(null);
  const heights = useRef(new Map<number, number>());
  const latest = useRef({ count, pinned });
  latest.current = { count, pinned };
  const [view, setView] = useState(() => firstView(4));
  const windowed = count > WINDOW_FROM;
  const shown = useRef(view);
  shown.current = view;
  const skipped = useRef(0);

  const estimate = () => {
    let sum = 0;
    for (const height of heights.current.values()) sum += height;
    return heights.current.size === 0 ? 0 : sum / heights.current.size;
  };

  const tops = (gap: number, rows: number, fallback: number) => {
    const result = new Array<number>(rows + 1);
    let y = 0;
    for (let row = 0; row < rows; row++) {
      result[row] = y;
      y += (heights.current.get(row) ?? fallback) + gap;
    }
    result[rows] = y;
    return result;
  };

  const place = () => {
    const el = grid.current;
    const box = scroller.current;
    if (el === null || box === null || heights.current.size === 0) return;
    const style = getComputedStyle(el);
    const columns = Math.max(1, style.gridTemplateColumns.split(" ").length);
    const gap = Number.parseFloat(style.rowGap) || 0;
    const { count: total, pinned: held } = latest.current;
    const rows = Math.ceil(total / columns);
    const fallback = estimate();
    const offsets = tops(gap, rows, fallback);
    const top = box.scrollTop - el.offsetTop;
    const bottom = top + box.clientHeight;
    let first = 0;
    while (first < rows - 1 && offsets[first + 1]! - gap <= top) first++;
    let last = first;
    while (last < rows && offsets[last]! < bottom) last++;
    first = Math.max(0, first - OVERSCAN_ROWS);
    last = Math.min(rows, last + OVERSCAN_ROWS);
    const pins: Pin[] = [];
    for (const index of [...held].sort((a, b) => a - b)) {
      const row = Math.floor(index / columns);
      if (row >= rows || (row >= first && row < last)) continue;
      pins.push({ index, top: offsets[row]! - offsets[first]! });
    }
    const next: View = { columns, first, last, before: offsets[first]!, after: offsets[rows]! - offsets[last]!, pins };
    const current = shown.current;
    if (
      current.columns === next.columns &&
      current.first === next.first &&
      current.last === next.last &&
      current.before === next.before &&
      current.after === next.after &&
      samePins(current.pins, next.pins)
    )
      return;
    setView(next);
  };

  const settle = () => {
    const el = grid.current;
    const box = scroller.current;
    if (el === null || box === null) return;
    const current = shown.current;
    const style = getComputedStyle(el);
    const columns = Math.max(1, style.gridTemplateColumns.split(" ").length);
    if (columns !== current.columns) {
      heights.current.clear();
      setView(firstView(columns));
      return;
    }
    const gap = Number.parseFloat(style.rowGap) || 0;
    const rows = Math.ceil(latest.current.count / columns);
    const before = estimate();
    const anchorTops = tops(gap, rows, before);
    const top = box.scrollTop - el.offsetTop;
    let anchor = 0;
    while (anchor < rows - 1 && anchorTops[anchor + 1]! - gap <= top) anchor++;
    const wasAt = anchorTops[anchor]!;
    const cards = el.children;
    let changed = false;
    for (let row = current.first; row < current.last; row++) {
      let tallest = 0;
      for (let column = 0; column < columns; column++) {
        if (row * columns + column >= latest.current.count) continue;
        const card = cards[skipped.current + (row - current.first) * columns + column];
        if (card !== undefined) tallest = Math.max(tallest, card.getBoundingClientRect().height);
      }
      if (tallest > 0 && Math.abs((heights.current.get(row) ?? 0) - tallest) > 0.01) {
        heights.current.set(row, tallest);
        changed = true;
      }
    }
    if (changed) {
      const nowAt = tops(gap, rows, estimate())[anchor]!;
      if (nowAt !== wasAt && anchor < current.first) box.scrollTop += nowAt - wasAt;
    }
    place();
  };

  useLayoutEffect(() => {
    if (windowed) settle();
  });

  useLayoutEffect(() => {
    const box = scroller.current;
    const el = grid.current;
    if (!windowed || box === null || el === null) return;
    let frame = 0;
    const schedule = () => {
      if (frame !== 0) return;
      frame = requestAnimationFrame(() => {
        frame = 0;
        place();
      });
    };
    box.addEventListener("scroll", schedule, { passive: true });
    const observer = new ResizeObserver(schedule);
    observer.observe(box);
    observer.observe(el);
    return () => {
      box.removeEventListener("scroll", schedule);
      observer.disconnect();
      cancelAnimationFrame(frame);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [windowed]);

  const from = windowed ? view.first * view.columns : 0;
  const to = windowed ? Math.min(count, view.last * view.columns) : count;
  const items: ReactElement[] = [];
  const offWindow = windowed ? view.pins : [];
  const pin = (at: Pin) =>
    render(at.index, { position: "absolute", left: 0, right: 0, top: at.top, gridRow: "1 / span 1", gridColumn: `${(at.index % view.columns) + 1} / span 1` });
  for (const at of offWindow) if (at.index < from) items.push(pin(at));
  skipped.current = items.length;
  for (let index = from; index < to; index++) items.push(render(index));
  for (const at of offWindow) if (at.index >= to) items.push(pin(at));

  return (
    <div ref={grid} className={className} style={windowed ? { position: "relative", paddingTop: view.before, paddingBottom: view.after } : undefined}>
      {items}
      {children}
    </div>
  );
};
