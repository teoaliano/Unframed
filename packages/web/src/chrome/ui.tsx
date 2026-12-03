import type { ReactElement, ReactNode } from "react";
import { Tooltip, TooltipPopup, TooltipTrigger } from "~/components/ui/tooltip";

/** The look of the chrome's floating cards (spec 12): glass over the canvas, the kit's border and radius. */
export const cornerCardClass = "box-border flex h-11 min-w-11 items-center gap-2 rounded-xl border border-(--corner-card-border) bg-(--corner-card-surface) p-1 shadow-lg/5 surface-glass";

export const HitArea = () => <span aria-hidden className="absolute -inset-x-0.5 -inset-y-1.5" />;

/** A kit tooltip on `children`, which must be the trigger element. */
export const Tip = ({ label, children, side = "bottom" }: { readonly label: ReactNode; readonly children: ReactElement; readonly side?: "top" | "bottom" | "left" | "right" }) => (
  <Tooltip>
    <TooltipTrigger render={children} />
    <TooltipPopup side={side} sideOffset={8}>
      {label}
    </TooltipPopup>
  </Tooltip>
);
