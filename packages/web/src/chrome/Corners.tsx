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

// The desktop shell moves these DOM hooks: keep their class names.
export const TopCorners = () => {
  const { settingsButton: SettingsButton } = useSlots();
  const activation = useActivation();
  const { active } = useTabState(activation);
  useTabShortcuts(activation);
  const left = useRef<HTMLDivElement>(null);
  const right = useRef<HTMLDivElement>(null);
  const [edges, setEdges] = useState({ left: 0, right: 0 });
  const os = platform();
  const settingsOnLeft = os === "win32";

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
          frame: { className: "absolute inset-x-0 top-0 *:data-[slot=top-bar-body]:z-[650]" },
          start: { ref: left, className: "unframed-chrome-left" },
          tabs: { className: "unframed-tabs", style: { left: edges.left, right: edges.right }, "data-testid": "tab-strip" },
          end: { ref: right, className: "unframed-chrome-right" },
        }}
      />
    </TooltipProvider>
  );
};
