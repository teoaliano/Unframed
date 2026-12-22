import { useCallback, useEffect, useRef } from "react";
import { useEditor, type TLShapeId } from "tldraw";
import { platform } from "../../canvas/platform.ts";
import { useSlots } from "../../chrome/slots.ts";
import type { RecipeMode } from "../state.ts";
import { GenerateTray, type TrayHandle } from "./GenerateTray.tsx";

export interface ComposerProps {
  readonly mode: "generate" | "agent";
  readonly project: string;
  readonly recipe: RecipeMode | undefined;
  readonly onCollapse: () => void;
}

const isSendKey = (event: { readonly key: string; readonly metaKey: boolean; readonly ctrlKey: boolean }) =>
  event.key === "Enter" && (platform() === "darwin" ? event.metaKey : event.ctrlKey);

const isEditable = (target: EventTarget | null) => target instanceof HTMLElement && target.closest("input, textarea, [contenteditable='true']") !== null;

export const Composer = ({ mode, project, recipe, onCollapse }: ComposerProps) => {
  const editor = useEditor();
  const { agentTray: AgentTray } = useSlots();
  const menus = useRef(new Map<string, (() => void) | undefined>());
  const tray = useRef<TrayHandle>(null);
  const root = useRef<HTMLDivElement>(null);

  const onMenuOpen = useCallback((key: string, open: boolean, close?: () => void) => {
    if (open) menus.current.set(key, close);
    else menus.current.delete(key);
  }, []);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      const closers = [...menus.current.values()].filter((close) => close !== undefined);
      if (closers.length === 0) return;
      event.preventDefault();
      event.stopPropagation();
      for (const close of closers) close();
    };
    window.addEventListener("keydown", onKeyDown, { capture: true });
    return () => window.removeEventListener("keydown", onKeyDown, { capture: true });
  }, []);

  const collapse = useRef(onCollapse);
  collapse.current = onCollapse;
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.target !== document.body || menus.current.size > 0) return;
      event.preventDefault();
      event.stopPropagation();
      collapse.current();
    };
    window.addEventListener("keydown", onKeyDown, { capture: true });
    return () => window.removeEventListener("keydown", onKeyDown, { capture: true });
  }, []);

  useEffect(() => {
    if (mode === "agent") return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (!isSendKey(event) || menus.current.size > 0) return;
      if (!root.current?.contains(event.target as Node) && isEditable(event.target)) return;
      event.preventDefault();
      event.stopPropagation();
      tray.current?.send();
    };
    window.addEventListener("keydown", onKeyDown, { capture: true });
    return () => window.removeEventListener("keydown", onKeyDown, { capture: true });
  }, [mode]);

  useEffect(
    () =>
      editor.sideEffects.registerBeforeChangeHandler("instance_page_state", (previous, next) => {
        const before = previous.selectedShapeIds;
        const after = next.selectedShapeIds;
        if (before === after || before.length === 0 || after.length !== 1 || editor.inputs.getShiftKey()) return next;
        const [clicked] = after as [TLShapeId];
        return { ...next, selectedShapeIds: before.includes(clicked) ? before : [...before, clicked] };
      }),
    [editor],
  );

  return (
    <div
      ref={root}
      className="box-border w-(--generate-composer-width) p-3 data-[tray=agent]:w-(--generate-composer-agent-width) data-[tray=agent]:p-0"
      role="group"
      aria-label="Composer"
      data-testid="composer"
      data-tray={mode}
      onKeyDownCapture={(event) => {
        editor.markEventAsHandled(event);
        if (menus.current.size > 0) return;
        if (event.key === "Escape") {
          event.preventDefault();
          event.stopPropagation();
          onCollapse();
        }
      }}
      onKeyDown={(event) => {
        event.stopPropagation();
      }}
    >
      {mode === "generate" ? (
        <GenerateTray project={project} recipe={recipe} onSent={onCollapse} onMenuOpen={onMenuOpen} handle={tray} />
      ) : AgentTray ? (
        <AgentTray project={project} close={onCollapse} onMenuOpen={onMenuOpen} />
      ) : null}
    </div>
  );
};
