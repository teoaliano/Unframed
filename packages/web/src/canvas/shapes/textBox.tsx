import { FileText } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { RichTextLabel, useEditor, useValue, type TextShapeUtilDisplayValues, type TLTextShape } from "tldraw";
import { ShapeLabel } from "./ShapeLabel.tsx";
import { weightStyle } from "./designed.tsx";
import { textBoxTextWidth } from "@unframed/domain";

export const textBoxOf = (shape: TLTextShape): { readonly h: number } | undefined => (shape.meta as { box?: { h: number } }).box;

export const TextBox = ({
  shape,
  dv,
  width,
  height,
  textHeight,
  name,
  empty,
  hint,
}: {
  readonly shape: TLTextShape;
  readonly dv: TextShapeUtilDisplayValues;
  readonly width: number;
  readonly height: number;
  readonly textHeight: number;
  readonly name: string | undefined;
  readonly empty: boolean;
  readonly hint: string;
}) => {
  const editor = useEditor();
  const isSelected = useValue("text box selected", () => editor.getOnlySelectedShapeId() === shape.id, [editor, shape.id]);
  const isEditing = useValue("text box editing", () => editor.getEditingShapeId() === shape.id, [editor, shape.id]);
  const scrolls = isSelected || isEditing;
  const scroller = useRef<HTMLDivElement>(null);
  const [more, setMore] = useState({ above: false, below: false });
  const measureMore = () => {
    const element = scroller.current;
    if (!element) return;
    const above = element.scrollTop > 0;
    const below = element.scrollTop + element.clientHeight < element.scrollHeight - 1;
    setMore((was) => (was.above === above && was.below === below ? was : { above, below }));
  };
  useEffect(() => {
    const element = scroller.current;
    if (!element) return;
    if (!scrolls) element.scrollTop = 0;
    measureMore();
    if (!scrolls) return;
    const stop = (event: WheelEvent) => {
      if (!event.ctrlKey && element.scrollHeight > element.clientHeight) event.stopPropagation();
    };
    element.addEventListener("wheel", stop, { passive: true });
    return () => element.removeEventListener("wheel", stop);
  }, [scrolls, textHeight, height]);
  const textWidth = textBoxTextWidth(width);
  const text = { fontFamily: dv.fontFamily, fontSize: dv.fontSize, lineHeight: dv.lineHeight };
  return (
    <div
      className="box-border flex flex-col rounded-2xl border border-(--text-box-border) bg-(--text-box-surface) px-2 pb-2"
      data-testid="text-box"
      {...(weightStyle(shape) === undefined ? {} : { "data-uf-weight": "" })}
      style={{ width, height, transform: `scale(${shape.props.scale})`, transformOrigin: "top left", ...weightStyle(shape) }}
    >
      <div className="flex h-10 shrink-0 items-center gap-1.5 px-1.5" data-testid="text-box-header">
        <FileText className="size-4 shrink-0 text-(--text-box-icon)" aria-hidden />
        <ShapeLabel shapeId={shape.id} kind="text-box" name={name} width={width - 48} text={name === undefined ? "Text box" : `@${name}`} title />
      </div>
      <div className="relative min-h-0 flex-1 overflow-hidden rounded-md border border-(--text-box-card-border) bg-(--text-box-card-surface) shadow-xs/5">
        <div
          ref={scroller}
          className={`relative box-border size-full px-8 py-6 data-more-below:mask-b-from-[calc(100%-(--spacing(12)))] data-more-above:mask-t-from-[calc(100%-(--spacing(8)))] ${scrolls ? "pointer-events-auto overflow-y-auto overscroll-contain [scrollbar-width:thin]" : "overflow-hidden"}`}
          data-testid="text-box-scroller"
          data-scrolls={scrolls ? "true" : undefined}
          data-more-above={more.above && !isEditing ? "" : undefined}
          data-more-below={more.below && !isEditing ? "" : undefined}
          onScroll={measureMore}
        >
          {empty && (
            <div className="pointer-events-none absolute top-6 left-8 whitespace-pre-wrap text-(--text-box-hint)" data-testid="prompt-hint" style={text}>
              {hint}
            </div>
          )}
          <RichTextLabel
            shapeId={shape.id}
            classNamePrefix="tl-text-shape"
            type="text"
            {...text}
            textAlign={shape.props.textAlign === "middle" ? "center" : shape.props.textAlign}
            verticalAlign="start"
            richText={shape.props.richText}
            labelColor={dv.color}
            isSelected={isSelected}
            textWidth={textWidth}
            textHeight={textHeight}
            showTextOutline={false}
            wrap
          />
        </div>
      </div>
    </div>
  );
};
