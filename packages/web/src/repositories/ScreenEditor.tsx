import type { Instance, ScreenShapeProps } from "@unframed/contracts";
import {
  editorPreviewViewport,
  NO_BRIDGE,
  pictureKeyOf,
  SCREEN_VIEWPORTS,
  screenChip,
  screenEditInstruction,
  screenLabel,
  type ChipElement,
  type DialsAnnouncement,
  type EditorKind,
  type EditorPreviewSize,
  type ScreenOverride,
} from "@unframed/domain";
import { useEffect, useRef } from "react";
import { useValue } from "tldraw";
import type { ChatClient } from "../agent/store.ts";
import { useCanvasDoc, type CanvasDoc } from "../canvas/doc.ts";
import { screenInstructions } from "../artifacts/ParametersPanel.tsx";
import type { EditorAdapter } from "../artifacts/editor/adapter.ts";
import { chipDataFor } from "../artifacts/editor/chipData.ts";
import type { EditSession } from "../artifacts/editor/editSession.ts";
import { ParametersContent } from "../artifacts/editor/Parameters.tsx";
import { draftScreenEdits, NO_SCREEN_DRAFT, type ScreenDraft } from "../artifacts/editor/tellAgent.ts";
import { artifactsOf } from "../artifacts/state.ts";
import type { EngineConnection } from "../rpc/engine.ts";
import { BranchChip } from "./BranchChip.tsx";
import { installEditorDemand } from "./demand.ts";
import { KeepScreenPage, OpenInBrowser, ResetScreen } from "./ScreenActions.tsx";
import { ScreenPreview } from "./ScreenPreview.tsx";
import { ScreenOverlay } from "./ScreenView.tsx";
import { repositoryState } from "./store.ts";

export const screenEditorFacts = (props: ScreenShapeProps) => ({
  kind: "screen" as EditorKind,
  target: "screen" as const,
  authored: false,
  file: "",
  title: props.title,
  fileName: undefined,
  dials: props.dials,
  mode: props.mode,
  locked: [] as string[],
  tag: "",
  screen: props,
});

const screenEditorTitle = (screen: ScreenShapeProps): string => screenLabel({ branch: screen.title, route: screen.route, state: screen.state });

const screenEditorSize = (screen: ScreenShapeProps): EditorPreviewSize => ({
  choice: "custom",
  custom: { width: Math.round(screen.w), height: Math.round(screen.h) },
});

const screenChips = (elements: ChipElement[], session: EditSession): ChipElement[] =>
  elements.map((element) => screenChip(element, session.reports[element.elementId ?? ""] ?? {}));

interface ScreenEditorInput {
  readonly doc: CanvasDoc;
  readonly engine: EngineConnection;
  readonly project: string;
  readonly shapeId: string;
  readonly screen: ScreenShapeProps | undefined;
  readonly chatClient: ChatClient;
  readonly session: () => EditSession;
}

export const useScreenEditor = ({ doc, engine, project, shapeId, screen, chatClient, session }: ScreenEditorInput) => {
  const isScreen = screen !== undefined;
  const instance = useValue("screen instance", () => (screen === undefined ? undefined : repositoryState(project).instances.get().get(screen.instance)), [project, screen?.instance]);
  const bridge = useValue("screen bridge", () => repositoryState(project).bridges.get().get(shapeId), [project, shapeId]);
  const heard = useValue("screen announcement", () => artifactsOf(doc).heard.get().get(shapeId), [doc, shapeId]);
  useEffect(() => (isScreen ? installEditorDemand(engine, project, () => (doc.shape(shapeId)?.props as { instance?: string } | undefined)?.instance) : undefined), [isScreen, engine, project, doc, shapeId]);
  const draft = useRef<ScreenDraft>(NO_SCREEN_DRAFT);

  const onOverrides = (overrides: readonly ScreenOverride[]) => {
    if (screen === undefined) return;
    const { reports, tree } = session();
    const elements = [...new Set(overrides.map((override) => override.edit.elementId))].map((id) => {
      const source = tree?.elements.find((element) => element.id === id);
      const override = overrides.find((each) => each.edit.elementId === id)!;
      return screenChip(chipDataFor(id, source, reports[id], false), { path: override.path, name: override.name });
    });
    const instruction =
      overrides.length === 0
        ? ""
        : screenEditInstruction({
            shape: shapeId.replace(/^shape:/, ""),
            branch: instance?.branch ?? screen.title,
            state: screen.state?.trim() || screen.route,
            worktree: instance?.worktree ?? "",
            overrides,
          });
    draft.current = draftScreenEdits(chatClient, shapeId, elements, instruction, draft.current);
  };
  const onNewDocument = () => {
    draft.current = NO_SCREEN_DRAFT;
  };
  const resize = (next: EditorPreviewSize) => {
    const chosen = editorPreviewViewport(next);
    if (chosen !== undefined) doc.update(shapeId, { w: chosen.width, h: chosen.height }, "screen viewport");
  };
  const state = { instance, bridge, heard };
  const adapter: EditorAdapter | undefined =
    screen === undefined
      ? undefined
      : {
          title: screenEditorTitle(screen),
          size: screenEditorSize(screen),
          resize,
          presets: SCREEN_VIEWPORTS,
          previewable: true,
          announcement: heard,
          chips: (elements) => screenChips(elements, session()),
          parameters: ({ title, railVisible }) => <ScreenParameters shapeId={shapeId} screen={screen} title={title} state={state} railVisible={railVisible} />,
          badge: <BranchChip owner={doc} shapeId={shapeId} />,
          actions: <ScreenHeaderActions owner={doc} shapeId={shapeId} />,
          stage: ({ overlay, onEdit, onEditReady }) => ({
            frame: <ScreenPreview shapeId={shapeId} props={screen} edit={{ onEdit, onEditReady }} overlay={overlay} />,
            cover: <ScreenEditorOverlay project={project} screen={screen} />,
          }),
        };
  return { onOverrides, onNewDocument, adapter };
};

interface ScreenEditorState {
  readonly instance: Instance | undefined;
  readonly bridge: boolean | undefined;
  readonly heard: DialsAnnouncement | undefined;
}

const ScreenParameters = ({
  shapeId,
  screen,
  title,
  state,
  railVisible,
}: {
  readonly shapeId: string;
  readonly screen: ScreenShapeProps;
  readonly title: string;
  readonly state: ScreenEditorState;
  readonly railVisible: boolean;
}) => {
  const doc = useCanvasDoc();
  return (
    <ParametersContent
      shapeId={shapeId}
      kind="page"
      title={title}
      announcement={state.heard}
      saved={screen.dials}
      post={(values) => artifactsOf(doc).posts.get(shapeId)?.(values)}
      place="editor"
      railVisible={railVisible}
      notice={state.bridge === false ? NO_BRIDGE : undefined}
      instructions={screenInstructions(state.instance === undefined ? undefined : { route: screen.route, branch: state.instance.branch, worktree: state.instance.worktree })}
    />
  );
};

const ScreenHeaderActions = ({ owner, shapeId }: { readonly owner: CanvasDoc; readonly shapeId: string }) => (
  <>
    <OpenInBrowser owner={owner} shapeId={shapeId} size="icon" />
    <ResetScreen owner={owner} shapeId={shapeId} size="icon" />
    <KeepScreenPage owner={owner} shapeId={shapeId} size="icon" />
  </>
);

const ScreenEditorOverlay = ({ project, screen }: { readonly project: string; readonly screen: ScreenShapeProps }) => (
  <ScreenOverlay project={project} instance={screen.instance} pictured={pictureKeyOf(screen) !== undefined} />
);
