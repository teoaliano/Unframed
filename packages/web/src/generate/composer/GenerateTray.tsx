import { UnframedError, type GenerationProvider, type Medium } from "@unframed/contracts";
import {
  composeSelection,
  GENERATION_PROVIDER_IDS,
  GENERATION_PROVIDERS,
  isGenerationProvider,
  VERCEL_VIDEO_BLOCKER,
  generationProviders,
  readRef,
  recipeEquals,
  recipeFromTray,
  resolveReferences,
  selectionHint,
  providerOf,
  trayProvider,
} from "@unframed/domain";
import { ArrowUp } from "lucide-react";
import { useCallback, useEffect, useImperativeHandle, useMemo, useRef, useState, type Ref } from "react";
import { useEditor, useValue, type TLShapeId } from "tldraw";
import { Badge } from "~/components/ui/badge";
import { Button, InlineButton } from "~/components/ui/button";
import { Spinner } from "~/components/ui/spinner";
import { Toggle, ToggleGroup } from "~/components/ui/toggle-group";
import { appliedRecipe, groupRecipeOf, setGroupRecipe } from "../../canvas/groupRecipes.ts";
import { MessageAction } from "../../chrome/MessageAction.tsx";
import { Tip } from "../../chrome/ui.tsx";
import { useEngine, useSettings } from "../../context.ts";
import { IMPORTED_RECIPE_NOTE, liveSource } from "../approximate.ts";
import { loadCatalogue, useCatalogue, usePricing } from "../catalogue.ts";
import { canvasShapes, resultShapes, toolbarShape } from "../facts.ts";
import { loadLastUsed, storedModel, type LastUsed } from "../lastUsed.ts";
import { mediumDefinition, registeredMedia, type PropValue, type RunSource, type TrayValues } from "../mediumRegistry.ts";
import { recipeProps } from "../recipeRuns.ts";
import { composerState, setMedium, type RecipeMode } from "../state.ts";
import { trayView } from "../trayView.ts";
import { InstructionEditor } from "./InstructionEditor.tsx";
import { ModelDialog } from "./ModelDialog.tsx";
import { PropTray } from "./PropTray.tsx";
import { NoKeyLine, StatusBand, StatusLine } from "./StatusLine.tsx";
import { sendToPanel, usePanelMessages, useNativePanel } from "../../native/panelBridge.ts";
import type { PanelTray } from "@unframed/contracts";

const messageOf = (error: unknown) => (error instanceof UnframedError || error instanceof Error ? error.message : String(error));

export const INSTRUCTION_PLACEHOLDER = "What should this make?";

/** How many sources a recipe records: its reference slots plus its prompt parts. */
const recipeSources = (recipe: RecipeMode): number =>
  recipe.recipe.references.length + recipe.recipe.selectionPrompt.split(/\n\n+/).filter((part) => part.trim() !== "").length;

const counted = (count: number, noun: string) => `${count} ${noun}${count === 1 ? "" : "s"}`;

/** The references a recipe sends, as `1 image and 2 videos`; undefined when it sends none. */
const recordedReferences = (recipe: RecipeMode): string | undefined => {
  const images = recipe.recipe.references.filter((ref) => ref.kind === "image").length;
  const videos = recipe.recipe.references.length - images;
  const parts = [...(images > 0 ? [counted(images, "image")] : []), ...(videos > 0 ? [counted(videos, "video")] : [])];
  return parts.length === 0 ? undefined : parts.join(" and ");
};

const recipeLineClass ="flex items-center gap-3 px-2.5 pb-1 text-xs";

/**
 * The line under the tray while the selection is exactly one group: Save as recipe for a
 * plain group; for a recipe group, whether the tray matches its recipe, Update recipe when
 * it does not, and Clear recipe. Only these buttons write to the group.
 */
const RecipeLine = ({
  groupId,
  medium,
  values,
  onDone,
}: {
  readonly groupId: TLShapeId;
  readonly medium: Medium;
  readonly values: TrayValues | undefined;
  /** The button pressed goes away with the change, so the keyboard goes back to the box. */
  readonly onDone: () => void;
}) => {
  const editor = useEditor();
  const name = useValue("group name", () => readRef(editor.getShape(groupId) ?? {}) ?? "", [editor, groupId]);
  const standing = useValue("group recipe", () => groupRecipeOf(editor.getShape(groupId)), [editor, groupId]);
  const current = values?.model === undefined ? undefined : recipeFromTray({ medium, model: values.model, props: values.props, ...(values.provider === undefined ? {} : { provider: values.provider }) });
  const save = () => {
    if (current) setGroupRecipe(editor, groupId, current);
    onDone();
  };
  const clear = () => {
    setGroupRecipe(editor, groupId, undefined);
    onDone();
  };
  if (!standing) {
    return (
      <div className={recipeLineClass} data-testid="recipe-line">
        <Tip label={`Keep these settings on @${name}. Its Generate uses them.`} side="top">
          <InlineButton tone="muted" disabled={!current} onClick={save}>
            Save as recipe
          </InlineButton>
        </Tip>
      </div>
    );
  }
  return (
    <div className={recipeLineClass} data-testid="recipe-line">
      {current && recipeEquals(current, standing) ? (
        <span className="text-(--generate-tray-note)">Recipe of @{name}</span>
      ) : (
        <InlineButton disabled={!current} onClick={save}>
          Update recipe
        </InlineButton>
      )}
      <InlineButton tone="muted" onClick={clear}>
        Clear recipe
      </InlineButton>
    </div>
  );
};

const ProviderSwitch = ({ provider, onChange }: { readonly provider: GenerationProvider; readonly onChange: (provider: GenerationProvider) => void }) => (
  <ToggleGroup
    role="radiogroup"
    aria-label="Provider"
    size="sm"
    value={[provider]}
    onValueChange={(next) => {
      const [picked] = next as GenerationProvider[];
      if (picked !== undefined) onChange(picked);
    }}
  >
    {GENERATION_PROVIDER_IDS.map((each) => (
      <Toggle key={each} value={each} role="radio" aria-checked={each === provider}>
        {GENERATION_PROVIDERS[each].label}
      </Toggle>
    ))}
  </ToggleGroup>
);

export interface TrayHandle {
  /** Sends, unless a send is already being acknowledged or something stops it. */
  send(): void;
}

export interface GenerateTrayProps {
  readonly project: string;
  readonly recipe: RecipeMode | undefined;
  /** Called once the engine has acknowledged the run: the composer collapses back to the bar. */
  readonly onSent: () => void;
  /** A menu or dialog opened or closed; `close` lets the shell close it on Esc. */
  readonly onMenuOpen: (key: string, open: boolean, close?: () => void) => void;
  readonly handle: Ref<TrayHandle>;
}

/**
 * The Generate tray: the medium switch and source count above the box, the instruction,
 * the estimate and send in it, status lines under it, and the model and props below.
 */
export const GenerateTray = ({ project, recipe, onSent, onMenuOpen, handle }: GenerateTrayProps) => {
  const editor = useEditor();
  const engine = useEngine();
  const settings = useSettings();
  const medium = useValue("composer medium", () => composerState(editor).get().medium, [editor]);
  const definition = mediumDefinition(medium) ?? registeredMedia()[0]!;
  const [stored, setStored] = useState<{ readonly medium: Medium; readonly value: LastUsed | null }>();
  // Another medium's values are never this one's, even for the render before the switch lands.
  const lastUsed = stored?.medium === medium ? stored.value : undefined;
  const [valuesByMedium, setValuesByMedium] = useState<Partial<Record<Medium, TrayValues>>>({});
  const [providerByMedium, setProviderByMedium] = useState<Partial<Record<Medium, { readonly provider: GenerationProvider; readonly switched?: string }>>>({});
  const carried = useRef<Partial<Record<Medium, TrayValues>>>({});
  const keys = settings ?? { hasKey: true, hasVercelKey: false };
  const offered = generationProviders(keys, medium);
  const routed = medium === "image" || medium === "text";
  const chosen = routed ? providerByMedium[medium] : undefined;
  const provider = chosen?.provider;
  const catalogue = useCatalogue(engine, definition.catalogue, provider, !routed || chosen !== undefined);
  const others = settings === undefined || offered.length < 2 ? "" : offered.filter((each) => each !== provider).join(",");
  useEffect(() => {
    if (!routed) return;
    for (const each of others.split(",")) if (isGenerationProvider(each)) void loadCatalogue(engine, definition.catalogue, each).catch(() => undefined);
  }, [engine, routed, definition.catalogue, others]);
  const [instruction, setInstruction] = useState(recipe?.recipe.instruction ?? "");
  const [dialogOpen, setDialogOpen] = useState(false);
  const [sending, setSending] = useState(false);
  const [failure, setFailure] = useState<string>();

  useEffect(() => {
    let live = true;
    void loadLastUsed(engine, medium).then((value) => {
      if (live) setStored({ medium, value: value ?? null });
    });
    return () => {
      live = false;
    };
  }, [engine, medium]);

  const entryOf = useCallback((model: string | undefined) => catalogue?.models.find((entry) => entry.id === model), [catalogue]);

  // The one recipe group the selection held when the composer opened (spec 06): its recipe is the tray's start.
  const [standing] = useState(() => (recipe ? undefined : appliedRecipe(editor)?.recipe));
  const audioOnly = settings !== undefined && GENERATION_PROVIDER_IDS.every((id) => !GENERATION_PROVIDERS[id].hasKey(settings)) && settings.hasElevenLabsKey;

  useEffect(() => {
    if (!routed || providerByMedium[medium] || settings === undefined) return;
    const recorded =
      recipe && recipe.recipe.medium === medium ? providerOf(recipe.recipe.provider) : standing && standing.medium === medium ? providerOf(standing.provider) : undefined;
    if (recorded === undefined && offered.length > 1 && lastUsed === undefined) return;
    const wanted = recorded ?? lastUsed?.provider;
    const answer = trayProvider({ medium, wanted, settings: keys });
    setProviderByMedium((current) => ({ ...current, [medium]: answer }));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [routed, providerByMedium, medium, lastUsed, settings, recipe, standing]);

  const switchProvider = (next: GenerationProvider) => {
    if (!routed || next === provider) return;
    const now = valuesByMedium[medium];
    if (now) carried.current[medium] = now;
    setProviderByMedium((current) => ({ ...current, [medium]: { provider: next } }));
    setValuesByMedium((current) => {
      const { [medium]: _dropped, ...rest } = current;
      return rest;
    });
  };
  const [openedOn] = useState(() => composerState(editor).get().medium);
  useEffect(() => {
    if (audioOnly && !recipe && !standing && openedOn !== "audio" && mediumDefinition("audio")) setMedium(editor, "audio");
  }, [editor, audioOnly, recipe, standing, openedOn]);
  useEffect(() => {
    if (standing && composerState(editor).get().medium !== standing.medium) setMedium(editor, standing.medium);
  }, [editor, standing]);

  // The tray opens on the recipe's values in recipe mode or on a recipe group, else the last-used values, else the defaults.
  useEffect(() => {
    if (valuesByMedium[medium] || !catalogue || lastUsed === undefined || (routed && provider === undefined)) return;
    const listed = (model: string | undefined) => (model !== undefined && catalogue.models.some((entry) => entry.id === model) ? model : undefined);
    const routing = routed && provider !== undefined ? { provider } : {};
    let values: TrayValues;
    const carry = carried.current[medium];
    if (carry && routed && provider !== undefined) {
      delete carried.current[medium];
      const kept = listed(carry.model);
      const model = kept ?? listed(storedModel(lastUsed, provider)) ?? catalogue.default;
      const props = definition.reset(carry.props, definition.params(entryOf(model)));
      values = { model, picked: kept !== undefined ? carry.picked : listed(storedModel(lastUsed, provider)) !== undefined, props, ...routing };
    } else if (recipe && recipe.recipe.medium === medium && chosen?.switched !== undefined) {
      const model = listed(recipe.recipe.model) ?? catalogue.default;
      const recorded = definition.fromRecipe(recipe.recipe);
      values = { model, picked: false, props: definition.keep(recorded, definition.params(entryOf(model), recorded)), ...routing };
    } else if (recipe && recipe.recipe.medium === medium) {
      // The recorded model is not a pick: only the model dialog makes one.
      const recorded = definition.fromRecipe(recipe.recipe);
      values = { model: recipe.recipe.model, picked: false, props: definition.keep(recorded, definition.params(entryOf(recipe.recipe.model), recorded)), ...routing };
    } else if (standing && standing.medium === medium) {
      const model = standing.model === "" || (chosen?.switched !== undefined && listed(standing.model) === undefined) ? catalogue.default : standing.model;
      values = { model, picked: false, props: recipeProps(definition, standing, entryOf(model)), ...routing };
    } else {
      const stored = listed(routed && provider !== undefined ? storedModel(lastUsed, provider) : lastUsed?.model);
      const model = stored ?? catalogue.default;
      const params = definition.params(entryOf(model), lastUsed?.props);
      values = { model, picked: stored !== undefined, props: lastUsed ? definition.keep(lastUsed.props, params) : definition.defaults(params), ...routing };
    }
    setValuesByMedium((current) => ({ ...current, [medium]: values }));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [valuesByMedium, medium, catalogue, lastUsed, recipe, standing, definition, entryOf, provider, routed]);

  const values = valuesByMedium[medium];
  const entry = entryOf(values?.model);
  const params = useMemo(() => definition.params(entry, values?.props), [definition, entry, values?.props]);
  const pricing = usePricing(engine, definition, provider !== undefined && GENERATION_PROVIDERS[provider].listPriced ? undefined : values?.model);

  const composition = useValue(
    "composition",
    () => composeSelection({ shapes: canvasShapes(editor), selected: editor.getSelectedShapeIds(), instruction, medium, referenceCap: params.referenceCap }),
    [editor, instruction, medium, params.referenceCap],
  );
  const hint = useValue(
    "source count",
    () => selectionHint(editor.getSelectedShapes().map((shape) => toolbarShape(editor, shape)), resultShapes(editor)),
    [editor],
  );

  const onlyGroup = useValue(
    "only group",
    () => {
      const only = editor.getOnlySelectedShape();
      return only?.type === "frame" ? only.id : undefined;
    },
    [editor],
  );

  const resolved = useValue("recipe instruction", () => (recipe ? resolveReferences(instruction, canvasShapes(editor)) : undefined), [editor, recipe, instruction]);
  const shapes = useValue("canvas shapes", () => canvasShapes(editor), [editor]);
  // An imported result (spec 11) sends from its sources as they are now.
  const live = useValue("imported recipe sources", () => (recipe?.recipe.approximate ? liveSource(editor, recipe.shapeId, recipe.recipe, instruction) : undefined), [editor, recipe, instruction]);
  const source: RunSource =
    live ??
    (recipe
      ? { kind: "recipe", recipe, instruction: resolved?.ok ? resolved.text.trim() : "", error: resolved?.ok === false ? resolved.error : undefined }
      : { kind: "selection", composition, selected: editor.getSelectedShapeIds(), shapes, instruction });
  const own = definition.status({
    source,
    hasKey: routed ? offered.length > 0 || settings === undefined : (settings?.hasKey ?? true),
    hasElevenLabsKey: settings?.hasElevenLabsKey ?? true,
    props: values?.props,
    entry,
    model: values?.model,
  });
  const videoInputWarning = provider === undefined ? undefined : GENERATION_PROVIDERS[provider].videoInputWarning;
  const droppedVideos = videoInputWarning !== undefined && source.kind === "selection" && source.composition.references.some((slot) => slot.kind === "video");
  const status = {
    ...own,
    warnings: [
      ...(chosen?.switched === undefined ? [] : [chosen.switched]),
      ...own.warnings,
      ...(droppedVideos && videoInputWarning !== undefined ? [videoInputWarning] : []),
    ],
    ...(medium === "video" && offered.length === 0 && generationProviders(keys, "image").length > 0 ? { keyMessage: VERCEL_VIDEO_BLOCKER } : {}),
  };
  const estimate = values ? definition.estimate({ pricing, props: values.props, source, entry, provider }) : undefined;
  const blocked = status.blockers.length > 0 || status.needsKey === true || values === undefined;

  const onMentionMenu = useCallback((open: boolean) => onMenuOpen("mention", open), [onMenuOpen]);
  const onTrayMenu = useCallback((open: boolean, close: () => void) => onMenuOpen("tray", open, close), [onMenuOpen]);

  const setValues = (next: TrayValues) => setValuesByMedium((current) => ({ ...current, [medium]: next }));

  // A stored value the model cannot honour clears itself once the catalogue is known.
  useEffect(() => {
    if (!values || !definition.heal) return;
    const healed = definition.heal({ props: values.props, entry, loaded: catalogue !== undefined });
    if (healed) setValuesByMedium((current) => ({ ...current, [medium]: { ...values, props: healed } }));
  }, [definition, values, entry, catalogue, medium]);

  // What the canvas draws from the tray (the role badges) reads its values here.
  useEffect(() => {
    trayView(editor).set({ medium, props: values?.props ?? {}, entry });
  }, [editor, medium, values?.props, entry]);
  useEffect(
    () => () => {
      trayView(editor).set(undefined);
    },
    [editor],
  );

  const box = useRef<{ readonly element: () => HTMLElement | null }>(null);
  const inFlight = useRef(false);
  const send = async () => {
    if (inFlight.current || blocked || !values) return;
    inFlight.current = true;
    setSending(true);
    setFailure(undefined);
    try {
      if ((await definition.send({ editor, engine, project, values, source })) !== "stay") onSent();
    } catch (error) {
      setFailure(messageOf(error));
    } finally {
      inFlight.current = false;
      setSending(false);
    }
  };
  useImperativeHandle(handle, () => ({ send: () => void send() }));

  const native = useNativePanel();
  const media = registeredMedia();
  const sourcesLine = recipe ? `recipe · ${counted(live ? live.selected.length : recipeSources(recipe), "source")}` : hint;
  const panelTray: PanelTray = {
    medium,
    media: media.map((each) => ({ id: each.medium, label: each.label })),
    sources: sourcesLine,
    instruction,
    placeholder: INSTRUCTION_PLACEHOLDER,
    model: values?.model === undefined ? null : { id: values.model, label: entry?.name ?? values.model },
    models: (catalogue?.models ?? []).map((each) => ({ id: each.id, label: each.name })),
    props: params.props.map((spec) => ({ key: spec.key, label: spec.label, value: String(values?.props[spec.key] ?? ""), values: [...spec.values] })),
    finalPrompt: source.kind === "selection" ? source.composition.prompt : source.instruction,
    cost: estimate ?? null,
    warnings: [...status.warnings],
    blockers: [...status.blockers, ...(status.keyMessage === undefined ? [] : [status.keyMessage])],
    failure: failure ?? null,
    sendLabel: definition.sendLabel(values ?? { model: undefined, picked: false, props: {} }),
    sending,
    canGenerate: !blocked && !sending,
  };
  const panelState = JSON.stringify(panelTray);
  useEffect(() => {
    if (native) sendToPanel({ type: "generate", tray: JSON.parse(panelState) as PanelTray });
  }, [native, panelState]);
  useEffect(() => (native ? () => sendToPanel({ type: "close", panel: "generate" }) : undefined), [native]);
  usePanelMessages(native, (message) => {
    if (message.type === "generate.medium") {
      const picked = media.find((each) => each.medium === message.medium);
      if (picked) setMedium(editor, picked.medium);
    } else if (message.type === "generate.instruction") setInstruction(message.text);
    else if (message.type === "generate.model") {
      if (!values || !catalogue?.models.some((each) => each.id === message.id)) return;
      setValues({ ...values, model: message.id, picked: true, props: definition.reset(values.props, definition.params(entryOf(message.id))) });
    } else if (message.type === "generate.prop") {
      if (!values) return;
      const spec = params.props.find((each) => each.key === message.key);
      if (spec === undefined || !spec.values.includes(message.value)) return;
      const before = values.props[message.key];
      const value: PropValue = typeof before === "number" ? Number(message.value) : typeof before === "boolean" ? message.value === "true" : message.value;
      setValues({ ...values, props: { ...values.props, [message.key]: value } });
    } else if (message.type === "generate.press") void send();
    else if (message.type === "closed" && message.panel === "generate") onSent();
  });

  const sources = sourcesLine;
  const recordedPrompt = recipe && !live ? recipe.recipe.selectionPrompt.trim() : "";
  const references = recipe && !live ? recordedReferences(recipe) : undefined;
  return (
    <div className="flex flex-col gap-2">
      <div className="flex items-center justify-between gap-2 px-0.5">
        {/* One choice of several: radio semantics on the kit's segmented toggle group. */}
        <ToggleGroup
          role="radiogroup"
          aria-label="Medium"
          value={[medium]}
          onValueChange={(next) => {
            const [picked] = next as Medium[];
            if (picked !== undefined) setMedium(editor, picked);
          }}
        >
          {media.map((each) => (
            <Toggle key={each.medium} value={each.medium} role="radio" aria-checked={each.medium === medium}>
              {each.label}
            </Toggle>
          ))}
        </ToggleGroup>
        {!recipe && hint.startsWith("@") ? (
          <Badge variant="outline" data-testid="source-count" data-chip="group">
            {sources}
          </Badge>
        ) : (
          <span className="whitespace-nowrap text-xs text-(--generate-tray-note)" data-testid="source-count">
            {sources}
          </span>
        )}
      </div>
      {live && recipe?.recipe.sentPrompt !== undefined && (
        <div className="flex flex-col gap-0.5 px-0.5 text-xs text-(--generate-tray-note)" data-testid="recipe-sent">
          <p className="m-0">{IMPORTED_RECIPE_NOTE}</p>
          <p className="m-0 max-h-24 overflow-y-auto whitespace-pre-wrap text-(--generate-tray-foreground)">{recipe.recipe.sentPrompt}</p>
        </div>
      )}
      {(recordedPrompt !== "" || references !== undefined) && (
        <div className="flex flex-col gap-0.5 px-0.5 text-xs text-(--generate-tray-note)" data-testid="recipe-sent">
          <p className="m-0">Sent ahead of your instruction:</p>
          {recordedPrompt !== "" && (
            <p className="m-0 line-clamp-3 whitespace-pre-wrap text-(--generate-tray-foreground)" title={recordedPrompt} data-testid="recipe-prompt">
              {recordedPrompt}
            </p>
          )}
          {references !== undefined && (
            <p className="m-0" data-testid="recipe-references">
              {recordedPrompt === "" ? references : `with ${references}`}
            </p>
          )}
        </div>
      )}
      {/* The box: the kit's field frame and focus ring around the editor, with send at its bottom right. */}
      <div className="relative flex min-h-27 flex-col rounded-lg border border-(--input-border) bg-(--input-surface)/(--input-surface-opacity) px-3 pt-2.5 pb-12 not-dark:bg-clip-padding shadow-xs shadow-(color:--input-shadow) ring-(--input-ring) transition-shadow has-focus-visible:border-(--input-border-focus) has-focus-visible:ring-3">
        <InstructionEditor
          initial={instruction}
          placeholder={INSTRUCTION_PLACEHOLDER}
          onChange={setInstruction}
          onMenuOpen={onMentionMenu}
          handle={box}
        />
        <div className="absolute right-2.5 bottom-2.5 flex items-center gap-2.5">
          {estimate !== undefined && (
            <span className="text-xs text-(--generate-tray-note) tabular-nums" data-testid="estimate">
              {estimate}
            </span>
          )}
          <MessageAction tone="pill" aria-busy={sending || undefined} data-sending={sending ? "true" : undefined} disabled={blocked || sending} onClick={() => void send()}>
            {sending ? <Spinner aria-hidden /> : <ArrowUp aria-hidden />}
            {sending && definition.sendingLabel !== undefined ? definition.sendingLabel : definition.sendLabel(values ?? { model: undefined, picked: false, props: {} })}
          </MessageAction>
        </div>
      </div>
      {definition.hint !== undefined && (
        <p className="m-0 px-0.5 text-xs text-(--generate-tray-note)" data-testid="medium-hint">
          {definition.hint}
        </p>
      )}
      {definition.Status && values ? (
        <definition.Status status={status} failure={failure} values={values} source={source} entry={entry} setProps={(props) => setValues({ ...values, props })} />
      ) : (status.warnings.length > 0 || status.blockers.length > 0 || status.needsKey === true || failure !== undefined) && (
        <StatusBand>
          {status.warnings.map((line) => (
            <StatusLine key={line} kind="warning">
              {line}
            </StatusLine>
          ))}
          {status.blockers.map((line) => (
            <StatusLine key={line} kind="blocked">
              {line}
            </StatusLine>
          ))}
          {status.needsKey === true && <NoKeyLine message={status.keyMessage} />}
          {failure !== undefined && <StatusLine kind="error">{failure}</StatusLine>}
        </StatusBand>
      )}
      <PropTray
        lead={
          routed && offered.length > 1 && provider !== undefined ? (
            <ProviderSwitch provider={provider} onChange={switchProvider} />
          ) : definition.Lead && values ? (
            <definition.Lead props={values.props} onChange={(props) => setValues({ ...values, props })} onMenuOpen={onMenuOpen} />
          ) : undefined
        }
        model={values?.model}
        catalogueReady={catalogue !== undefined && catalogue.models.length > 0 && values !== undefined}
        params={params}
        extra={definition.trayProps}
        props={values?.props ?? {}}
        addable={definition.addable}
        onModelClick={() => {
          setDialogOpen(true);
          onMenuOpen("dialog", true);
        }}
        onChange={(props: Record<string, PropValue>) => values && setValues({ ...values, props })}
        onMenuOpen={onTrayMenu}
      />
      {onlyGroup !== undefined && !recipe && <RecipeLine groupId={onlyGroup} medium={medium} values={values} onDone={() => box.current?.element()?.focus()} />}
      <ModelDialog
        open={dialogOpen}
        onOpenChange={(open) => {
          setDialogOpen(open);
          onMenuOpen("dialog", open);
        }}
        title={definition.dialogTitle}
        browseUrl={routed && provider !== undefined ? GENERATION_PROVIDERS[provider].browse[medium] : definition.browseUrl}
        browseLabel={routed && provider !== undefined ? GENERATION_PROVIDERS[provider].browseLabel : (definition.browseLabel ?? "Browse on OpenRouter")}
        columns={definition.modelColumns ?? "openrouter"}
        models={catalogue?.models ?? []}
        current={values?.model}
        finalFocus={() => box.current?.element() ?? null}
        onPick={(model) => {
          if (!values) return;
          const props = model === values.model ? values.props : definition.reset(values.props, definition.params(entryOf(model)));
          setValues({ model, picked: true, props, ...(values.provider === undefined ? {} : { provider: values.provider }) });
        }}
      />
      {definition.Overlay && <definition.Overlay project={project} onSent={onSent} onMenuOpen={onMenuOpen} />}
    </div>
  );
};
