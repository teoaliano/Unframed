import type { Kit } from "@unframed/contracts";
import { artifactTitle, type ArtifactKind, type DialsAnnouncement, type EditorKind } from "@unframed/domain";
import { useCallback, useRef, useState } from "react";
import { ArtifactFrame, type EditMessage } from "../ArtifactFrame.tsx";
import type { MotionTransport } from "../timeline/transport.ts";
import type { EditorAdapter } from "./adapter.ts";
import type { EditSession } from "./editSession.ts";
import { ParametersContent } from "./Parameters.tsx";
import { usePreviewSize } from "./PreviewSize.tsx";

export interface PageEditorFacts {
  readonly kind: EditorKind;
  readonly file: string;
  readonly title: string;
  readonly fileName: string | undefined;
  readonly mode: string | undefined;
}

interface PageEditorInput {
  readonly project: string;
  readonly shapeId: string;
  readonly facts: PageEditorFacts | undefined;
  readonly dials: Readonly<Record<string, unknown>> | undefined;
  readonly session: EditSession;
  readonly port: number | undefined;
  readonly reloads: number;
  readonly kit: Kit | null;
  readonly editing: boolean;
  readonly onEdit: (message: EditMessage) => void;
  readonly onEditReady: (send: (message: unknown) => void) => void;
  readonly transport: MotionTransport;
}

export const usePageEditor = ({ project, shapeId, facts, dials, session, port, reloads, kit, editing, onEdit, onEditReady, transport }: PageEditorInput): EditorAdapter | undefined => {
  const [size, resize] = usePreviewSize(project, shapeId);
  const [announcement, setAnnouncement] = useState<DialsAnnouncement>();
  const clearAnnouncement = useCallback(() => setAnnouncement(undefined), []);
  const post = useRef<((values: unknown) => void) | undefined>(undefined);
  const onReady = useCallback((send: (values: unknown) => void) => {
    post.current = send;
  }, []);
  const onPlayerReady = useCallback((send: (message: unknown) => void) => transport.connect(send), [transport]);
  if (facts === undefined) return undefined;
  const kind = facts.kind as ArtifactKind;
  const hasFile = facts.file !== "";
  return {
    title: artifactTitle(facts),
    size,
    resize,
    presets: undefined,
    previewable: hasFile,
    announcement,
    chips: (elements) => elements,
    parameters: ({ title, railVisible }) => (
      <ParametersContent
        shapeId={shapeId}
        kind={kind}
        title={title}
        announcement={announcement}
        saved={dials}
        onWrite={(values) => session.releaseDials(values as Record<string, unknown>)}
        beforeApply={() => session.commit()}
        post={(values) => post.current?.(values)}
        place="editor"
        railVisible={railVisible}
      />
    ),
    badge: null,
    actions: null,
    stage: ({ overlay }) =>
      !hasFile
        ? { note: `This ${facts.kind} has no file yet. Ask the agent to write one.` }
        : port === undefined
          ? undefined
          : {
              frame: (
                <>
                  <ArtifactFrame
                    key={reloads}
                    project={project}
                    kind={kind}
                    file={facts.file}
                    previewPort={port}
                    dials={dials}
                    kit={kit}
                    mode={facts.mode}
                    interactive
                    lazy={false}
                    onAnnounce={setAnnouncement}
                    onReady={onReady}
                    editable={editing}
                    onEdit={onEdit}
                    onEditReady={onEditReady}
                    onSwapped={clearAnnouncement}
                    onPlayer={transport.onPlayerMessage}
                    onPlayerReady={onPlayerReady}
                  />
                  {overlay}
                </>
              ),
            },
  };
};
