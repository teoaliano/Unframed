import { Tooltip as TooltipPrimitive } from "@base-ui/react/tooltip";
import { useLayoutEffect, useRef, type ReactNode } from "react";

import { cn } from "~/lib/utils";

const TooltipProvider = TooltipPrimitive.Provider;

const Tooltip = TooltipPrimitive.Root;

function TooltipTrigger(props: TooltipPrimitive.Trigger.Props) {
  return <TooltipPrimitive.Trigger data-slot="tooltip-trigger" {...props} />;
}

const LOOSENED: ReadonlyArray<readonly [string, string, string]> = [
  ['[data-slot="tooltip-positioner"]', "--positioner-width", "max-content"],
  ['[data-slot="tooltip-positioner"]', "--available-width", "max-content"],
  ['[data-slot="tooltip-popup"]', "--popup-width", "auto"],
];

const fitToLines = (text: HTMLElement) => {
  text.style.removeProperty("width");
  const restore = LOOSENED.flatMap(([selector, property, value]) => {
    const element = text.closest<HTMLElement>(selector);
    if (element === null) return [];
    const previous = element.style.getPropertyValue(property);
    element.style.setProperty(property, value);
    return [() => element.style.setProperty(property, previous)];
  });
  const box = text.getBoundingClientRect();
  const range = document.createRange();
  range.selectNodeContents(text);
  const right = Math.max(box.left, ...[...range.getClientRects()].map((rect) => rect.right));
  restore.forEach((undo) => undo());
  if (box.width > 0 && right > box.left) text.style.width = `${Math.ceil(((right - box.left) * parseFloat(getComputedStyle(text).width)) / box.width)}px`;
};

function TooltipText({ children }: { children: ReactNode }) {
  const ref = useRef<HTMLSpanElement>(null);
  useLayoutEffect(() => {
    if (ref.current !== null) fitToLines(ref.current);
  });
  return (
    <span ref={ref} className="block max-w-full" data-slot="tooltip-text">
      {children}
    </span>
  );
}

function TooltipPopup({
  className,
  align = "center",
  sideOffset = 4,
  side = "top",
  variant = "default",
  anchor,
  children,
  ...props
}: TooltipPrimitive.Popup.Props & {
  align?: TooltipPrimitive.Positioner.Props["align"];
  side?: TooltipPrimitive.Positioner.Props["side"];
  sideOffset?: TooltipPrimitive.Positioner.Props["sideOffset"];
  /** `code` renders monospace content that breaks anywhere, for paths and commands. */
  variant?: "default" | "glass" | "code";
  anchor?: TooltipPrimitive.Positioner.Props["anchor"];
}) {
  return (
    <TooltipPrimitive.Portal>
      <TooltipPrimitive.Positioner
        align={align}
        anchor={anchor}
        className="pointer-events-none z-[140] h-(--positioner-height) w-(--positioner-width) max-w-(--available-width) transition-[top,left,right,bottom,transform] data-instant:transition-none"
        data-slot="tooltip-positioner"
        side={side}
        sideOffset={sideOffset}
      >
        <TooltipPrimitive.Popup
          className={cn(
            "relative flex h-(--popup-height,auto) w-(--popup-width,auto) origin-(--transform-origin) text-balance rounded-md text-xs transition-[width,height,scale,opacity] before:pointer-events-none before:absolute before:inset-0 before:rounded-[calc(var(--radius-md)-1px)] before:shadow-(--shadow-app-edge) data-ending-style:scale-98 data-starting-style:scale-98 data-ending-style:opacity-0 data-starting-style:opacity-0 data-instant:duration-0",
            variant === "glass"
              ? "dropdown-glass border-(--tooltip-glass-border) bg-(--tooltip-glass-surface) text-(--tooltip-glass-foreground) shadow-xl shadow-(color:--tooltip-glass-shadow) before:hidden"
              : variant === "code"
                ? "border border-(--tooltip-code-border) bg-(--tooltip-code-surface) text-(--tooltip-code-foreground) not-dark:bg-clip-padding shadow-md shadow-(color:--tooltip-code-shadow)"
                : "border border-(--tooltip-default-border) bg-(--tooltip-default-surface) text-(--tooltip-default-foreground) not-dark:bg-clip-padding shadow-md shadow-(color:--tooltip-default-shadow)",
            // One wrap width for prose; code dumps get more room and break anywhere.
            variant === "code"
              ? "max-w-120 wrap-anywhere text-left font-mono text-2xs leading-relaxed"
              : "max-w-80 wrap-anywhere whitespace-normal leading-snug",
            className,
          )}
          data-slot="tooltip-popup"
          {...props}
        >
          <TooltipPrimitive.Viewport
            className="relative size-full overflow-clip px-(--viewport-inline-padding) py-1 [--viewport-inline-padding:--spacing(2)] data-instant:transition-none **:data-current:data-ending-style:opacity-0 **:data-current:data-starting-style:opacity-0 **:data-previous:data-ending-style:opacity-0 **:data-previous:data-starting-style:opacity-0 **:data-current:w-[calc(var(--popup-width)-2*var(--viewport-inline-padding)-2px)] **:data-previous:w-[calc(var(--popup-width)-2*var(--viewport-inline-padding)-2px)] **:data-previous:truncate **:data-current:opacity-100 **:data-previous:opacity-100 **:data-current:transition-opacity **:data-previous:transition-opacity"
            data-slot="tooltip-viewport"
          >
            <TooltipText>{children}</TooltipText>
          </TooltipPrimitive.Viewport>
        </TooltipPrimitive.Popup>
      </TooltipPrimitive.Positioner>
    </TooltipPrimitive.Portal>
  );
}

export { TooltipProvider, Tooltip, TooltipTrigger, TooltipPopup };
