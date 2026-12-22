import { useEffect } from "react";
import type { ProjectActivation } from "../project/activation.ts";
import { platform } from "../canvas/platform.ts";
import { isDeviceClient } from "../deviceMode.ts";
import { OPEN_PROJECT_LIST } from "./tabEvents.ts";

const typing = (target: EventTarget | null): boolean => {
  if (!(target instanceof HTMLElement)) return false;
  return target.isContentEditable || target.closest("[contenteditable='true'], input, textarea, select") !== null;
};

const dialogOpen = (): boolean => document.querySelector("[role=dialog], [role=alertdialog]") !== null;

export const useTabShortcuts = (activation: ProjectActivation): void => {
  useEffect(() => {
    const mac = platform() === "darwin";
    const onKey = (event: KeyboardEvent) => {
      if (typing(event.target) || dialogOpen()) return;
      const cmd = mac ? event.metaKey : event.ctrlKey;
      const key = event.key;
      const { order } = activation.tabState();
      const active = activation.selectedTab();

      if (event.ctrlKey && key === "Tab" && order.length > 0) {
        const at = Math.max(0, order.indexOf(active ?? ""));
        const step = event.shiftKey ? -1 : 1;
        const next = order[(at + step + order.length) % order.length];
        event.preventDefault();
        if (next !== undefined) void activation.activate(next);
        return;
      }

      const manages = !isDeviceClient();

      if (manages && event.altKey && !cmd && (key === "ArrowLeft" || key === "ArrowRight")) {
        const focused = document.activeElement instanceof HTMLElement ? document.activeElement.dataset.project : undefined;
        if (focused === undefined) return;
        event.preventDefault();
        activation.stepTab(focused, key === "ArrowLeft" ? -1 : 1);
        return;
      }

      if (!cmd) return;
      const lower = key.toLowerCase();
      if (!event.shiftKey && lower === "t") {
        event.preventDefault();
        window.dispatchEvent(new Event(OPEN_PROJECT_LIST));
      } else if (!event.shiftKey && lower === "w") {
        if (active === undefined || !manages) return;
        event.preventDefault();
        if (!activation.tabState().pinned.includes(active)) void activation.closeTab(active);
      } else if (event.shiftKey && lower === "t") {
        if (!manages) return;
        event.preventDefault();
        void activation.reopenClosed();
      } else if (!event.shiftKey && /^[1-9]$/.test(key) && order.length > 0) {
        const target = key === "9" ? order[order.length - 1] : order[Number(key) - 1];
        if (target === undefined) return;
        event.preventDefault();
        void activation.activate(target);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [activation]);
};
