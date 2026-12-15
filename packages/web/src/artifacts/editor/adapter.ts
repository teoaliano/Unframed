import type { ChipElement, DialsAnnouncement, EditorPreviewSize } from "@unframed/domain";
import type { ReactNode } from "react";
import type { EditMessage } from "../ArtifactFrame.tsx";
import type { PreviewPreset } from "./PreviewSize.tsx";

export interface EditorStageInput {
  readonly overlay: ReactNode;
  readonly onEdit: (message: EditMessage) => void;
  readonly onEditReady: (send: (message: unknown) => void) => void;
}

export type EditorStage = { readonly note: string } | { readonly frame: ReactNode; readonly cover?: ReactNode } | undefined;

export interface EditorAdapter {
  readonly title: string;
  readonly size: EditorPreviewSize;
  readonly resize: (next: EditorPreviewSize) => void;
  readonly presets: ReadonlyArray<PreviewPreset> | undefined;
  readonly previewable: boolean;
  readonly announcement: DialsAnnouncement | undefined;
  readonly chips: (elements: ChipElement[]) => ChipElement[];
  readonly parameters: (input: { readonly title: string; readonly railVisible: boolean }) => ReactNode;
  readonly badge: ReactNode;
  readonly actions: ReactNode;
  readonly stage: (input: EditorStageInput) => EditorStage;
}
