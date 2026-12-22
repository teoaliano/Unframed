import type { GenerationProvider, Medium, ModelEntry, ResultRecipe } from "@unframed/contracts";
import type { CanvasShape, Composition, ModelParams } from "@unframed/domain";
import type { ComponentType } from "react";
import type { Editor } from "tldraw";
import type { EngineConnection, Payload } from "../rpc/engine.ts";
import type { RecipeMode } from "./state.ts";

export type PropValue = string | number | boolean;
export type TrayProps = Readonly<Record<string, PropValue>>;

export interface TrayValues {
  readonly model: string | undefined;
  readonly picked: boolean;
  readonly props: TrayProps;
  readonly provider?: GenerationProvider | undefined;
}

export interface TrayStatus {
  readonly warnings: ReadonlyArray<string>;
  readonly blockers: ReadonlyArray<string>;
  readonly needsKey?: boolean | undefined;
  readonly keyMessage?: string | undefined;
}

export type RunSource =
  | {
      readonly kind: "selection";
      readonly composition: Composition;
      readonly selected: ReadonlyArray<string>;
      readonly shapes: ReadonlyArray<CanvasShape>;
      readonly instruction: string;
      readonly answersFor?: string | undefined;
    }
  | { readonly kind: "recipe"; readonly recipe: RecipeMode; readonly instruction: string; readonly error?: string | undefined };

export interface SendInput {
  readonly editor: Editor;
  readonly engine: EngineConnection;
  readonly project: string;
  readonly values: TrayValues;
  readonly source: RunSource;
  readonly remember?: boolean;
}

export type SendOutcome = void | "stay" | { readonly batchId?: string; readonly shapeIds?: ReadonlyArray<string> };

export interface MediumStatusProps {
  readonly status: TrayStatus;
  readonly failure: string | undefined;
  readonly values: TrayValues;
  readonly source: RunSource;
  readonly entry: ModelEntry | undefined;
  readonly setProps: (props: Record<string, PropValue>) => void;
}

export interface MediumDefinition {
  readonly medium: Medium;
  readonly label: string;
  readonly catalogue: Payload<"models.list">["medium"];
  readonly dialogTitle: string;
  readonly browseUrl: string;
  readonly params: (entry: ModelEntry | undefined, props?: TrayProps) => ModelParams;
  readonly defaults: (params: ModelParams) => Record<string, PropValue>;
  readonly reset: (props: TrayProps, params: ModelParams) => Record<string, PropValue>;
  readonly keep: (props: TrayProps, params: ModelParams) => Record<string, PropValue>;
  readonly pricing: (engine: EngineConnection, model: string) => Promise<unknown>;
  readonly estimate: (input: {
    readonly pricing: unknown;
    readonly props: TrayProps;
    readonly source: RunSource;
    readonly entry?: ModelEntry | undefined;
    readonly provider?: GenerationProvider | undefined;
  }) => string | undefined;
  readonly status: (input: {
    readonly source: RunSource;
    readonly hasKey: boolean;
    readonly hasElevenLabsKey?: boolean | undefined;
    readonly props?: TrayProps | undefined;
    readonly entry?: ModelEntry | undefined;
    readonly model?: string | undefined;
  }) => TrayStatus;
  readonly sendLabel: (values: TrayValues) => string;
  readonly sendingLabel?: string;
  readonly addable?: (params: ModelParams, key: string, props: TrayProps) => PropValue | undefined;
  readonly Status?: ComponentType<MediumStatusProps>;
  readonly roles?: (input: { readonly composition: Composition; readonly props: TrayProps; readonly entry: ModelEntry | undefined }) => Readonly<Record<string, string>>;
  readonly heal?: (input: { readonly props: TrayProps; readonly entry: ModelEntry | undefined; readonly loaded: boolean }) => Record<string, PropValue> | undefined;
  readonly send: (input: SendInput) => Promise<SendOutcome>;
  readonly fromRecipe: (recipe: ResultRecipe) => TrayProps;
  readonly trayProps?: ReadonlyArray<TrayPropDefinition>;
  readonly Overlay?: ComponentType<TrayOverlayProps>;
  readonly Lead?: ComponentType<LeadChipProps>;
  readonly hint?: string;
  readonly browseLabel?: string;
  readonly modelColumns?: "openrouter" | "languages";
}

export interface LeadChipProps {
  readonly props: TrayProps;
  readonly onChange: (props: Record<string, PropValue>) => void;
  readonly onMenuOpen: (key: string, open: boolean, close?: () => void) => void;
}

export interface TrayPropDefinition {
  readonly key: string;
  readonly label: string;
  readonly inTray: (props: TrayProps) => boolean;
  readonly offered?: (params: ModelParams) => boolean;
  readonly addValue: (props: TrayProps) => string;
  readonly add: (props: TrayProps) => Record<string, PropValue>;
  readonly Chip: ComponentType<TrayPropChipProps>;
}

export interface TrayPropChipProps {
  readonly props: TrayProps;
  readonly params: ModelParams;
  readonly onChange: (props: Record<string, PropValue>) => void;
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
}

export interface TrayOverlayProps {
  readonly project: string;
  readonly onSent: () => void;
  readonly onMenuOpen: (key: string, open: boolean) => void;
}

const registry: MediumDefinition[] = [];

export const registerMedium = (definition: MediumDefinition): void => {
  if (!registry.some((each) => each.medium === definition.medium)) registry.push(definition);
};

export const registeredMedia = (): ReadonlyArray<MediumDefinition> => {
  const order: Medium[] = ["image", "video", "text", "audio"];
  return [...registry].sort((a, b) => order.indexOf(a.medium) - order.indexOf(b.medium));
};

export const mediumDefinition = (medium: Medium): MediumDefinition | undefined => registry.find((each) => each.medium === medium);
