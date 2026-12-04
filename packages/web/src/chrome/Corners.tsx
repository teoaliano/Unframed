import { TooltipProvider } from "~/components/ui/tooltip";
import { InlineButton } from "~/components/ui/button";
import { toggleHome, useHomeOpen } from "../home/state.ts";
import logoUrl from "../../../../assets/brand/logo.svg?url";
import { useEffect, useRef, useState } from "react";
import { platform } from "../canvas/platform.ts";
import { useActivation } from "../context.ts";
import { useTabState } from "../project/activation.ts";
import { TabStrip } from "./TabStrip.tsx";
import { useTabShortcuts } from "./tabShortcuts.ts";
import { useSlots } from "./slots.ts";

/** Windows draws its caption buttons over the top-right corner (spec 01's repair). */
const CAPTION_WIDTH = 144;

const LogoMark = () => (
  <span
    role="img"
    aria-label="Unframed"
    className="block size-4.5 shrink-0 bg-(--top-bar-logo)"
    style={{ mask: `url("${logoUrl}") center / contain no-repeat`, WebkitMask: `url("${logoUrl}") center / contain no-repeat` }}
  />
);

const LogoButton = () => {
  const open = useHomeOpen();
  return (
    <InlineButton aria-label="Projects" aria-pressed={open} data-testid="home-logo" className="[-webkit-app-region:no-drag]" onClick={toggleHome}>
      <LogoMark />
    </InlineButton>
  );
};

/**
 * The top bar (spec 17): one full-width bar, drawn by `components/ui/top-bar`. Its three regions keep
 * the DOM hooks of spec 01 (`.unframed-chrome-left`, `.unframed-tabs`, `.unframed-chrome-right`), so the
 * shell can still move them. Settings sits at the end opposite the window controls: the top-right on
 * macOS, the start region on Windows, right after the logo.
 */
export const TopCorners = () => {
  const { settingsButton: SettingsButton, leftCardDocked, artifactEditorOpen } = useSlots();
  const activation = useActivation();
  const { active } = useTabState(activation);
  useTabShortcuts(activation);
  const left = useRef<HTMLDivElement>(null);
  const right = useRef<HTMLDivElement>(null);
  const [edges, setEdges] = useState({ left: 0, right: 0 });
  const os = platform();
  const settingsOnLeft = os === "win32";
  const docked = leftCardDocked && !artifactEditorOpen;

  useEffect(() => {
    const measure = () => {
      const leftRight = left.current?.getBoundingClientRect().right ?? 0;
      const rightWidth = right.current?.getBoundingClientRect().width ?? 0;
      setEdges({
        left: Math.max(leftRight, 0),
        right: settingsOnLeft ? CAPTION_WIDTH + 20 : rightWidth + 20,
      });
    };
    measure();
    const observer = new ResizeObserver(measure);
    for (const element of [left.current, right.current]) if (element) observer.observe(element);
    return () => observer.disconnect();
  }, [settingsOnLeft, active]);

  return (
    <TooltipProvider delay={400}>
      <TabStrip
        platform={settingsOnLeft ? "windows" : "macos"}
        controls="space"
        logo={<LogoButton />}
        settings={SettingsButton && <SettingsButton />}
        regions={{
          // The bar's fill and outline sit with the strip above the docked rail (600). Under it, the rail hid the bar's left
          // flare and bottom border, and the rail's right border showed through the bar.
          frame: { className: "absolute inset-x-0 top-0 *:data-[slot=top-bar-body]:z-[650]" },
          start: {
            ref: left,
            className: "unframed-chrome-left data-docked:z-[700] data-docked:border-transparent data-docked:bg-transparent",
            "data-docked": docked ? "" : undefined,
          },
          tabs: { className: "unframed-tabs", style: { left: edges.left, right: edges.right }, "data-testid": "tab-strip" },
          end: { ref: right, className: "unframed-chrome-right" },
        }}
      />
    </TooltipProvider>
  );
};
