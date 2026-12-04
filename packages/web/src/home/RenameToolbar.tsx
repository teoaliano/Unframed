import { Suspense, useEffect, useRef, useState, type KeyboardEvent } from "react";
import { Button } from "~/components/ui/button";
import { Input } from "~/components/ui/input";
import { Popover, PopoverPopup, PopoverTrigger } from "~/components/ui/popover";
import { ColourSwatches, SwatchFace, type ColourView } from "../canvas/StyleRow.tsx";
import { DialScope, preloadDial } from "../canvas/dialLazy.tsx";
import { ToolbarHint, ToolbarSurface } from "../generate/SelectionToolbar.tsx";

const COLOUR_POPUP = "data-home-colour";

const viewOf = (colour: string | undefined): ColourView => ({ value: colour ?? "", shown: colour ?? "", mixed: false });

export const RenameToolbar = ({
  label,
  initial,
  hint,
  colour,
  onColour,
  onCommit,
  onCancel,
}: {
  readonly label: string;
  readonly initial: string;
  readonly hint: string;
  readonly colour?: { readonly value: string | undefined } | undefined;
  readonly onColour?: (next: string | null) => void;
  readonly onCommit: (name: string) => void;
  readonly onCancel: () => void;
}) => {
  const [name, setName] = useState(initial);
  const [picking, setPicking] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  const latest = useRef({ name, onCommit, onCancel });
  latest.current = { name, onCommit, onCancel };
  const done = useRef(false);

  const finish = (commit: boolean) => {
    if (done.current) return;
    done.current = true;
    if (commit) latest.current.onCommit(latest.current.name);
    else latest.current.onCancel();
  };

  const colourable = colour !== undefined;
  useEffect(() => {
    if (colourable) void preloadDial();
  }, [colourable]);

  useEffect(() => {
    const away = (event: PointerEvent) => {
      const target = event.target;
      if (!(target instanceof Element)) return;
      if (root.current?.contains(target) || target.closest(`[${COLOUR_POPUP}]`) !== null) return;
      finish(true);
    };
    document.addEventListener("pointerdown", away, true);
    return () => document.removeEventListener("pointerdown", away, true);
  }, []);

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (!(event.target instanceof Node) || root.current?.contains(event.target) !== true) return;
    if (event.key === "Enter") {
      event.preventDefault();
      finish(true);
    } else if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      finish(false);
    }
  };

  return (
    <ToolbarSurface ref={root} role="toolbar" aria-label={label} data-testid="home-rename-toolbar" className="transition-[opacity,scale] duration-150 ease-out starting:scale-95 starting:opacity-0 motion-reduce:transition-none" onKeyDown={onKeyDown}>
      {colour !== undefined && onColour !== undefined && (
        <Popover open={picking} onOpenChange={setPicking}>
          <PopoverTrigger render={<Button variant="ghost" size="icon-sm" aria-label="Colour" />}>
            <SwatchFace kind="fill" view={viewOf(colour.value)} />
          </PopoverTrigger>
          <PopoverPopup side="top" padding="compact" className="w-fit" aria-label="Colour" {...{ [COLOUR_POPUP]: "" }}>
            {picking && (
              <Suspense fallback={null}>
                <DialScope>
                  <ColourSwatches label="Colour" view={viewOf(colour.value)} onPick={(hex) => onColour(hex === "none" ? null : hex)} close={() => setPicking(false)} />
                </DialScope>
              </Suspense>
            )}
          </PopoverPopup>
        </Popover>
      )}
      <Input
        autoFocus
        size="sm"
        aria-label="Name"
        placeholder="Name"
        spellCheck={false}
        className="w-44"
        value={name}
        onFocus={(event) => event.currentTarget.select()}
        onChange={(event) => setName(event.target.value)}
      />
      <ToolbarHint className="pe-1.5">{hint}</ToolbarHint>
    </ToolbarSurface>
  );
};
