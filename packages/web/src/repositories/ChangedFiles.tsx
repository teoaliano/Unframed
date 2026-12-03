import type { InstanceDiff } from "@unframed/contracts";
import { useLayoutEffect, useRef, useState } from "react";
import { flushSync } from "react-dom";

const ROW_HEIGHT = 16;
const ROW_GAP = 4;
const ROW_PITCH = ROW_HEIGHT + ROW_GAP;
const OVERSCAN = 120;
const FIRST_SCREEN = 24;

type Span = { readonly start: number; readonly end: number };

const ChangedPath = ({ path }: { readonly path: string }) => {
  const cut = path.lastIndexOf("/") + 1;
  return (
    <span className="flex min-w-0" title={path}>
      {cut > 0 && <span className="min-w-0 truncate">{path.slice(0, cut)}</span>}
      <span className="max-w-full shrink-0 truncate [direction:rtl]">
        <bdi>{path.slice(cut)}</bdi>
      </span>
    </span>
  );
};

export const ChangedFiles = ({ files }: { readonly files: InstanceDiff["files"] }) => {
  const scroller = useRef<HTMLDivElement>(null);
  const [span, setSpan] = useState<Span>({ start: 0, end: Math.min(files.length, FIRST_SCREEN) });
  const spanOf = (element: HTMLDivElement): Span => ({
    start: Math.max(0, Math.floor(element.scrollTop / ROW_PITCH) - OVERSCAN),
    end: Math.min(files.length, Math.ceil((element.scrollTop + element.clientHeight) / ROW_PITCH) + OVERSCAN),
  });
  useLayoutEffect(() => {
    if (scroller.current !== null) setSpan(spanOf(scroller.current));
  }, [files.length]);
  const follow = (element: HTMLDivElement) => {
    const next = spanOf(element);
    if (next.start !== span.start || next.end !== span.end) flushSync(() => setSpan(next));
  };
  return (
    <div ref={scroller} role="list" className="max-h-60 overflow-auto font-mono text-xs" aria-label="Changed files" onScroll={(event) => follow(event.currentTarget)}>
      <div role="presentation" className="relative" style={{ height: files.length * ROW_PITCH - ROW_GAP }}>
        {files.slice(span.start, span.end).map((file, offset) => (
          <div
            key={file.path}
            className="absolute inset-x-0 flex h-4 justify-between gap-2"
            style={{ top: (span.start + offset) * ROW_PITCH }}
            role="listitem"
            aria-posinset={span.start + offset + 1}
            aria-setsize={files.length}
            data-testid="changed-file"
          >
            <ChangedPath path={file.path} />
            <span className="shrink-0 text-(--selection-toolbar-hint)">{file.binary ? "binary" : `+${file.additions} −${file.deletions}`}</span>
          </div>
        ))}
      </div>
    </div>
  );
};
