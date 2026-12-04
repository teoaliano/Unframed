import type { ScreenShapeProps } from "@unframed/contracts";
import { useEffect, useRef, type ReactNode } from "react";
import { useCanvasDoc } from "../canvas/doc.ts";
import { useCanvasProject } from "../context.ts";
import { useScreenSlot } from "./framePool.tsx";
import { ScreenPlaceholder, type ScreenEditHooks } from "./ScreenView.tsx";
import { holdScreen } from "./tiers.ts";

export const ScreenPreview = ({ shapeId, props, edit, overlay }: { readonly shapeId: string; readonly props: ScreenShapeProps; readonly edit: ScreenEditHooks; readonly overlay?: ReactNode }) => {
  const doc = useCanvasDoc();
  const project = useCanvasProject();
  const element = useRef<HTMLDivElement>(null);
  useEffect(() => holdScreen(project, shapeId), [project, shapeId]);
  const write = (next: ScreenShapeProps) => {
    doc.update(shapeId, { ...next, steps: undefined, mocks: undefined, state: undefined }, "screen navigation");
    return true;
  };
  const status = useScreenSlot(project, shapeId, {
    element,
    clip: () => element.current?.parentElement ?? null,
    owner: doc,
    props,
    interactive: true,
    selected: false,
    editor: true,
    write,
    restore: (next) => doc.update(shapeId, { steps: undefined, mocks: undefined, state: undefined, ...next }, "reset screen"),
    edit,
    overlay,
  });
  return (
    <div ref={element} className="absolute inset-0 overflow-hidden" data-testid="screen-preview" data-route={props.route} data-live={status.live ? "true" : undefined} data-painted={status.settled ? "true" : undefined}>
      <ScreenPlaceholder project={project} shapeId={shapeId} props={props} painted={status.settled} />
    </div>
  );
};
