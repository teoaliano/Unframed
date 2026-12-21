const widths = new Map<string, number>();

let context: CanvasRenderingContext2D | null | undefined;

export const textWidth = (font: string) => (text: string): number => {
  const key = `${font}\n${text}`;
  const known = widths.get(key);
  if (known !== undefined) return known;
  context ??= document.createElement("canvas").getContext("2d");
  if (!context) return 0;
  if (widths.size > 4000) widths.clear();
  context.font = font;
  const width = context.measureText(text).width;
  widths.set(key, width);
  return width;
};

const watched = new Map<Element, (width: number) => void>();

let observer: ResizeObserver | undefined;

export const watchWidth = (element: Element, onWidth: (width: number) => void): (() => void) => {
  observer ??= new ResizeObserver((entries) => {
    for (const entry of entries) watched.get(entry.target)?.(entry.contentRect.width);
  });
  watched.set(element, onWidth);
  observer.observe(element);
  return () => {
    watched.delete(element);
    observer?.unobserve(element);
  };
};
