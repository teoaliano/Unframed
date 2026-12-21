import type { ScreenShapeProps } from "@unframed/contracts";
import {
  checkSteps,
  KEEP_SCREEN_PAGE,
  mapFlowInstruction,
  NOTHING_RECORDED_YET,
  OTHER_ORIGINS_SHOWN,
  otherOriginsNote,
  RECORD_RESPONSES,
  recordedResponsesLabel,
  recordingLabel,
  RECORDING_FULL,
  RECORDING_RESPONSES_FULL,
  recordSavedMessage,
  recordSaveNote,
  openSetupWarnings,
  previewHostFor,
  SCREEN_VIEWPORTS,
  screenUrl,
  setupNotes,
  setupTag,
  showStatesInstruction,
  STOP_RECORDING_RESPONSES,
} from "@unframed/domain";
import { ChevronDown, Circle, CopyPlus, DatabaseZap, ExternalLink, Info, LayoutGrid, Lock, MonitorSmartphone, RotateCcw, Square, TriangleAlert, WandSparkles, Workflow } from "lucide-react";
import { useId, useLayoutEffect, useRef, useState } from "react";
import { useEditor, useValue, type Editor, type TLShape, type TLShapeId } from "tldraw";
import { Button, InlineButton } from "~/components/ui/button";
import { Popover, PopoverPopup, PopoverTrigger } from "~/components/ui/popover";
import { Input } from "~/components/ui/input";
import { Textarea } from "~/components/ui/textarea";
import { Menu, MenuPopup, MenuRadioGroup, MenuRadioItem, MenuRadioItemIndicator, MenuTrigger } from "~/components/ui/menu";
import { messageOf, useChatClient } from "../agent/store.ts";
import { Tip } from "../chrome/ui.tsx";
import { useCanvasProject, useEngine } from "../context.ts";
import { showError, showNotice } from "../toasts.tsx";
import { NO_PROVIDER, useAskAgent } from "./askAgent.ts";
import { BranchChip, placeScreenBeside, screenPropsOf, useScreenInstance, type PlaceScreen } from "./BranchChip.tsx";
import type { StoreOwner } from "../canvas/doc.ts";
import { keepablePage, keepScreenPage, recordingOf, resetScreen, startRecording, stopRecording } from "./framePool.tsx";
import { repositoryState, useRepositorySetup } from "./store.ts";

const POPUP_OFFSET = 10;

const updateScreen = (editor: Editor, shapeId: TLShapeId, patch: Partial<ScreenShapeProps>, mark: string) => {
  const shape = editor.getShape(shapeId);
  if (!shape) return;
  editor.markHistoryStoppingPoint(mark);
  editor.store.put([{ ...shape, props: { ...shape.props, ...patch } } as TLShape]);
};

export const OpenInBrowser = ({ owner, shapeId, size = "icon-sm", hitArea = false }: { readonly owner: StoreOwner; readonly shapeId: string; readonly size?: "icon-sm" | "icon"; readonly hitArea?: boolean }) => {
  const project = useCanvasProject();
  const url = useValue(
    "screen url",
    () => {
      const props = screenPropsOf(owner, shapeId);
      const instance = props === undefined ? undefined : repositoryState(project).instances.get().get(props.instance);
      return props === undefined || instance?.state !== "live" || instance.proxyPort === null ? undefined : screenUrl(instance.proxyPort, props.route, previewHostFor(window.location.hostname));
    },
    [owner, shapeId, project],
  );
  return (
    <Tip label="Open in browser">
      <Button variant="ghost" size={size} hitArea={hitArea} className="shrink-0" aria-label="Open in browser" disabled={url === undefined} onClick={() => url !== undefined && window.open(url, "_blank", "noopener,noreferrer")}>
        <ExternalLink aria-hidden />
      </Button>
    </Tip>
  );
};

export const ResetScreen = ({ owner, shapeId, size = "icon-sm", hitArea = false }: { readonly owner: StoreOwner; readonly shapeId: string; readonly size?: "icon-sm" | "icon"; readonly hitArea?: boolean }) => {
  const project = useCanvasProject();
  const instance = useScreenInstance(owner, shapeId);
  return (
    <Tip label="Reset">
      <Button variant="ghost" size={size} hitArea={hitArea} className="shrink-0" aria-label="Reset" disabled={instance?.state !== "live"} onClick={() => resetScreen(project, shapeId)}>
        <RotateCcw aria-hidden />
      </Button>
    </Tip>
  );
};

export const KeepScreenPage = ({ owner, shapeId, size = "icon-sm", hitArea = false }: { readonly owner: StoreOwner; readonly shapeId: string; readonly size?: "icon-sm" | "icon"; readonly hitArea?: boolean }) => {
  const project = useCanvasProject();
  const keepable = useValue("screen keepable page", () => keepablePage(project, shapeId, screenPropsOf(owner, shapeId)) !== undefined, [project, owner, shapeId]);
  return (
    <Tip label={KEEP_SCREEN_PAGE}>
      <Button variant="ghost" size={size} hitArea={hitArea} className="shrink-0" aria-label={KEEP_SCREEN_PAGE} disabled={!keepable} onClick={() => keepScreenPage(project, shapeId)}>
        <Lock aria-hidden />
      </Button>
    </Tip>
  );
};

const KeepView = ({ shapeId }: { readonly shapeId: TLShapeId }) => {
  const editor = useEditor();
  const instance = useScreenInstance(editor, shapeId);
  return (
    <Tip label="Duplicate">
      <Button
        variant="ghost"
        size="icon-sm"
        hitArea
        aria-label="Duplicate"
        disabled={instance === undefined || instance.state === "removed"}
        onClick={() => instance !== undefined && placeScreenBeside(editor, shapeId, instance, "keep this view", "view")}
      >
        <CopyPlus aria-hidden />
      </Button>
    </Tip>
  );
};

const ViewportMenu = ({ shapeId }: { readonly shapeId: TLShapeId }) => {
  const editor = useEditor();
  const size = useValue(
    "screen viewport",
    () => {
      const props = screenPropsOf(editor, shapeId);
      return props === undefined ? "" : `${Math.round(props.w)}×${Math.round(props.h)}`;
    },
    [editor, shapeId],
  );
  return (
    <Menu>
      <Tip label="Change viewport">
        <MenuTrigger render={<Button variant="outline" size="sm" hitArea aria-label={`Viewport ${size}`} data-testid="screen-viewport" />}>
          <MonitorSmartphone aria-hidden />
          <span className="tabular-nums">{size}</span>
          <ChevronDown aria-hidden className="opacity-72" />
        </MenuTrigger>
      </Tip>
      <MenuPopup align="start" sideOffset={POPUP_OFFSET} className="min-w-44">
        <MenuRadioGroup
          value={size}
          onValueChange={(value) => {
            const viewport = SCREEN_VIEWPORTS.find((choice) => `${choice.w}×${choice.h}` === value);
            if (viewport) updateScreen(editor, shapeId, { w: viewport.w, h: viewport.h }, "screen viewport");
          }}
        >
          {SCREEN_VIEWPORTS.map((choice) => (
            <MenuRadioItem key={choice.name} value={`${choice.w}×${choice.h}`} closeOnClick>
              <span className="flex w-full items-center gap-3">
                {choice.name}
                <span className="ms-auto tabular-nums opacity-72">{`${choice.w}×${choice.h}`}</span>
                <MenuRadioItemIndicator keepMounted className="me-0.5 data-unchecked:invisible" />
              </span>
            </MenuRadioItem>
          ))}
        </MenuRadioGroup>
      </MenuPopup>
    </Menu>
  );
};

const MapFlow = ({ shapeId }: { readonly shapeId: TLShapeId }) => {
  const editor = useEditor();
  const project = useCanvasProject();
  const ask = useAskAgent();
  const [open, setOpen] = useState(false);
  const [flow, setFlow] = useState("");
  const [busy, setBusy] = useState(false);
  const map = () => {
    const props = screenPropsOf(editor, shapeId);
    const instance = props === undefined ? undefined : repositoryState(project).instances.get().get(props.instance);
    if (props === undefined || instance === undefined) return;
    setBusy(true);
    ask(shapeId, mapFlowInstruction({ shape: shapeId.replace(/^shape:/, ""), state: props.state?.trim() || props.route, route: props.route, branch: instance.branch, worktree: instance.worktree, flow }))
      .then(() => {
        setOpen(false);
        setFlow("");
      })
      .catch((error: unknown) => showError(messageOf(error)))
      .finally(() => setBusy(false));
  };
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <Tip label="Map a Flow">
        <PopoverTrigger render={<Button variant="ghost" size="icon-sm" hitArea aria-label="Map a Flow" />}>
          <Workflow aria-hidden />
        </PopoverTrigger>
      </Tip>
      <PopoverPopup side="bottom" align="start" sideOffset={POPUP_OFFSET} padding="compact" className="w-80" aria-label="Map a Flow">
        <form
          className="flex flex-col gap-2"
          aria-label="Map a Flow"
          onSubmit={(event) => {
            event.preventDefault();
            map();
          }}
        >
          <Textarea
            size="sm"
            aria-label="Flow"
            placeholder="Describe the flow to map, or leave it empty and the agent maps the whole app."
            value={flow}
            autoFocus
            onChange={(event) => setFlow(event.target.value)}
            onKeyDown={(event) => {
              if (event.key !== "Enter" || event.shiftKey || event.nativeEvent.isComposing) return;
              event.preventDefault();
              event.currentTarget.form?.requestSubmit();
            }}
          />
          <Button type="submit" size="sm" className="self-end" disabled={busy}>
            {flow.trim() === "" ? "Map the app" : "Map this flow"}
          </Button>
        </form>
      </PopoverPopup>
    </Popover>
  );
};

const RecordSteps = ({ shapeId }: { readonly shapeId: TLShapeId }) => {
  const editor = useEditor();
  const project = useCanvasProject();
  const instance = useScreenInstance(editor, shapeId);
  const recording = useValue("screen recording", () => recordingOf(project, shapeId), [project, shapeId]);
  const [open, setOpen] = useState(false);
  const [name, setName] = useState("");
  const control = useRef<HTMLButtonElement>(null);
  const refocus = useRef(false);
  const recordingNow = recording !== undefined;
  useLayoutEffect(() => {
    if (!refocus.current) return;
    refocus.current = false;
    control.current?.focus();
  }, [recordingNow]);
  if (recording === undefined)
    return (
      <Tip label="Record steps">
        <Button
          ref={control}
          variant="ghost"
          size="icon-sm"
          hitArea
          aria-label="Record steps"
          disabled={instance?.state !== "live"}
          onClick={() => {
            refocus.current = true;
            startRecording(project, shapeId, screenPropsOf(editor, shapeId)?.steps?.length ?? 0);
          }}
        >
          <Circle aria-hidden />
        </Button>
      </Tip>
    );
  const close = () => {
    refocus.current = true;
    setOpen(false);
    setName("");
    stopRecording(project, shapeId);
  };
  const save = () => {
    const props = screenPropsOf(editor, shapeId);
    if (props === undefined || instance === undefined || name.trim() === "") return;
    const all = checkSteps([...(props.steps ?? []), ...recording.steps]);
    if ("error" in all) {
      showError(all.error);
      return;
    }
    placeScreenBeside(editor, shapeId, instance, "record steps", "state", { steps: [...all.steps], state: name.trim() });
    close();
  };
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <Tip label="Stop recording">
        <PopoverTrigger render={<Button ref={control} variant="destructive-outline" size="sm" hitArea aria-label="Stop recording" data-testid="screen-recording" data-listening={recording.listening ? "true" : "false"} />}>
          <Square aria-hidden />
          <span className="min-w-27 text-start tabular-nums">{recordingLabel(recording)}</span>
        </PopoverTrigger>
      </Tip>
      <PopoverPopup side="bottom" align="start" sideOffset={POPUP_OFFSET} padding="compact" className="w-80" aria-label="Save the recorded state" finalFocus={() => recordingOf(project, shapeId) !== undefined}>
        <form
          className="flex flex-col gap-2"
          aria-label="Save the recorded state"
          onSubmit={(event) => {
            event.preventDefault();
            save();
          }}
        >
          <Input size="sm" aria-label="State" placeholder="Name the state, such as the menu open" value={name} autoFocus onChange={(event) => setName(event.target.value)} />
          {recording.dropped && <p className="m-0 text-xs text-(--selection-toolbar-hint)">{RECORDING_FULL}</p>}
          <span className="flex justify-end gap-1.5">
            <Button type="button" variant="ghost" size="sm" onClick={close}>
              Discard
            </Button>
            <Button type="submit" size="sm" disabled={recording.steps.length === 0 || name.trim() === ""}>
              Save as a new Screen
            </Button>
          </span>
        </form>
      </PopoverPopup>
    </Popover>
  );
};

const RecordResponses = ({ shapeId }: { readonly shapeId: TLShapeId }) => {
  const editor = useEditor();
  const project = useCanvasProject();
  const engine = useEngine();
  const instance = useScreenInstance(editor, shapeId);
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [allOrigins, setAllOrigins] = useState(false);
  const nothingYet = useId();
  const originsNote = useId();
  const control = useRef<HTMLButtonElement>(null);
  const refocus = useRef<boolean | undefined>(undefined);
  const recording = instance?.recording ?? null;
  const recordingNow = recording !== null;
  useLayoutEffect(() => {
    if (refocus.current !== recordingNow || busy) return;
    refocus.current = undefined;
    control.current?.focus();
  }, [recordingNow, busy]);
  const stop = (save: boolean) => {
    if (instance === undefined || busy) return;
    refocus.current = false;
    setBusy(true);
    engine
      .call("instances.recordStop", { project, id: instance.id, save })
      .then((result) => {
        setOpen(false);
        setAllOrigins(false);
        if (!save) return;
        const message = recordSavedMessage(result);
        showNotice(message.title, "info", message.description);
      })
      .catch((error: unknown) => {
        refocus.current = undefined;
        showError(messageOf(error));
      })
      .finally(() => setBusy(false));
  };
  if (recording === null)
    return (
      <Tip label={RECORD_RESPONSES}>
        <Button
          ref={control}
          variant="ghost"
          size="icon-sm"
          hitArea
          aria-label={RECORD_RESPONSES}
          disabled={instance?.state !== "live" || busy}
          onClick={() => {
            if (instance === undefined) return;
            refocus.current = true;
            setBusy(true);
            engine
              .call("instances.recordStart", { project, id: instance.id })
              .catch((error: unknown) => {
                refocus.current = undefined;
                showError(messageOf(error));
              })
              .finally(() => setBusy(false));
          }}
        >
          <DatabaseZap aria-hidden />
        </Button>
      </Tip>
    );
  return (
    <Popover
      open={open}
      onOpenChange={(next) => {
        setOpen(next);
        if (!next) setAllOrigins(false);
      }}
    >
      <Tip label={STOP_RECORDING_RESPONSES}>
        <PopoverTrigger render={<Button ref={control} variant="destructive-outline" size="sm" hitArea aria-label={STOP_RECORDING_RESPONSES} data-testid="screen-recording-responses" />}>
          <Square aria-hidden />
          <span className="min-w-27 text-start tabular-nums">{recordedResponsesLabel(recording.responses)}</span>
        </PopoverTrigger>
      </Tip>
      <PopoverPopup side="bottom" align="start" sideOffset={POPUP_OFFSET} padding="compact" className="w-80" aria-label="Save the recorded responses">
        <div className="flex max-h-[calc(var(--available-height)-(--spacing(4)))] flex-col gap-2 text-xs">
          <p className="m-0">{recordSaveNote(recording.file)}</p>
          {recording.otherOrigins.length > 0 && (
            <p id={originsNote} className="m-0 min-h-0 overflow-y-auto text-(--selection-toolbar-hint)" data-testid="recording-other-origins">
              {otherOriginsNote(recording.otherOrigins, recording.otherOriginsMore, allOrigins)}
            </p>
          )}
          {recording.otherOrigins.length + recording.otherOriginsMore > OTHER_ORIGINS_SHOWN && (
            <p className="m-0">
              <InlineButton aria-expanded={allOrigins} aria-controls={originsNote} onClick={() => setAllOrigins(!allOrigins)}>
                {allOrigins ? "Show fewer" : "Show all"}
              </InlineButton>
            </p>
          )}
          {recording.full && <p className="m-0 text-(--selection-toolbar-hint)">{RECORDING_RESPONSES_FULL}</p>}
          {recording.responses === 0 && <p id={nothingYet} className="m-0 text-(--selection-toolbar-hint)">{NOTHING_RECORDED_YET}</p>}
          <span className="flex justify-end gap-1.5">
            <Button type="button" variant="ghost" size="sm" disabled={busy} onClick={() => stop(false)}>
              Discard
            </Button>
            <Button type="button" size="sm" disabled={busy || recording.responses === 0} aria-describedby={recording.responses === 0 ? nothingYet : undefined} onClick={() => stop(true)}>
              Save as mock file
            </Button>
          </span>
        </div>
      </PopoverPopup>
    </Popover>
  );
};

const ShowStates = ({ shapeId }: { readonly shapeId: TLShapeId }) => {
  const editor = useEditor();
  const project = useCanvasProject();
  const engine = useEngine();
  const ask = useAskAgent();
  const [busy, setBusy] = useState(false);
  const show = () => {
    const props = screenPropsOf(editor, shapeId);
    const instance = props === undefined ? undefined : repositoryState(project).instances.get().get(props.instance);
    if (props === undefined || instance === undefined) return;
    setBusy(true);
    engine
      .call("screens.showStates", { project, shape: shapeId })
      .then(({ placed, cases, route }) =>
        placed > 0 ? undefined : ask(shapeId, showStatesInstruction({ shape: shapeId.replace(/^shape:/, ""), route, branch: instance.branch, worktree: instance.worktree, cases })),
      )
      .catch((error: unknown) => showError(messageOf(error)))
      .finally(() => setBusy(false));
  };
  return (
    <Tip label="Show states">
      <Button variant="ghost" size="icon-sm" hitArea aria-label="Show states" disabled={busy} onClick={show}>
        <LayoutGrid aria-hidden />
      </Button>
    </Tip>
  );
};

const SetupWarning = ({ project, warning }: { readonly project: string; readonly warning: string }) => {
  const engine = useEngine();
  const client = useChatClient(engine, project);
  const [busy, setBusy] = useState<"fix" | "dismiss">();
  const run = async (by: "fix" | "dismiss") => {
    if (busy !== undefined) return;
    setBusy(by);
    try {
      if (by === "dismiss") {
        const { repository } = await engine.call("repositories.dismissWarning", { project, warning });
        repositoryState(project).repository.set(repository);
        return;
      }
      const { chatId } = await engine.call("repositories.setup", { project, warning });
      if (chatId === null) throw new Error(NO_PROVIDER);
      client.setUi({ open: true, chosen: chatId, collapsed: false });
    } catch (error) {
      showError(messageOf(error));
    } finally {
      setBusy(undefined);
    }
  };
  return (
    <li className="flex flex-col gap-1.5" data-testid="setup-warning">
      <span data-testid="setup-note-warning">{warning}</span>
      <span className="flex gap-1.5">
        <Button variant="outline" size="xs" disabled={busy !== undefined} onClick={() => void run("fix")}>
          <WandSparkles aria-hidden />
          {busy === "fix" ? "Asking…" : "Fix with agent"}
        </Button>
        <Button variant="ghost" size="xs" disabled={busy !== undefined} onClick={() => void run("dismiss")}>
          Dismiss
        </Button>
      </span>
    </li>
  );
};

const SetupNotes = () => {
  const project = useCanvasProject();
  const setup = useRepositorySetup(project);
  const tag = setupTag(setup);
  const warnings = openSetupWarnings(setup);
  const notes = setupNotes(setup);
  if (tag === undefined && warnings.length === 0 && notes.length === 0) return null;
  const label = warnings.length === 0 ? "From Setup" : warnings.length === 1 ? "1 Setup warning" : `${warnings.length} Setup warnings`;
  return (
    <Popover>
      <Tip label={label}>
        <PopoverTrigger
          render={warnings.length === 0 ? <Button variant="ghost" size="icon-sm" hitArea aria-label={label} /> : <Button variant="warning-outline" size="sm" hitArea aria-label={label} />}
          data-testid="screen-setup-notes"
        >
          {warnings.length === 0 ? <Info aria-hidden /> : <TriangleAlert aria-hidden />}
          {warnings.length > 0 && warnings.length}
        </PopoverTrigger>
      </Tip>
      <PopoverPopup side="bottom" align="start" sideOffset={POPUP_OFFSET} padding="compact" className="w-80" aria-label="From Setup">
        <div className="flex flex-col gap-3 text-xs">
          {warnings.length > 0 && (
            <ul className="m-0 flex list-none flex-col gap-3 p-0" aria-label="Setup warnings">
              {warnings.map((warning) => (
                <SetupWarning key={warning} project={project} warning={warning} />
              ))}
            </ul>
          )}
          {notes.length > 0 && (
            <ul className="m-0 flex list-disc flex-col gap-1 ps-4" aria-label="Setup notes">
              {notes.map((note) => (
                <li key={note} data-testid="setup-note">
                  {note}
                </li>
              ))}
            </ul>
          )}
          {tag !== undefined && (
            <span data-testid="setup-note-mocks">
              <span className="text-(--selection-toolbar-hint)">Mocked: </span>
              {tag}
            </span>
          )}
        </div>
      </PopoverPopup>
    </Popover>
  );
};

export const ScreenActions = ({ shapeId }: { readonly shapeId: TLShapeId }) => {
  const editor = useEditor();
  const place: PlaceScreen = (instance, mark, carry) => void placeScreenBeside(editor, shapeId, instance, mark, carry);
  return (
    <div className="contents [&_[data-slot=button-hit-area]]:min-w-8.5">
      <BranchChip owner={editor} shapeId={shapeId} place={place} hitArea popupOffset={POPUP_OFFSET} />
      <ViewportMenu shapeId={shapeId} />
      <OpenInBrowser owner={editor} shapeId={shapeId} hitArea />
      <ResetScreen owner={editor} shapeId={shapeId} hitArea />
      <KeepScreenPage owner={editor} shapeId={shapeId} hitArea />
      <SetupNotes />
      <KeepView shapeId={shapeId} />
      <RecordSteps shapeId={shapeId} />
      <RecordResponses shapeId={shapeId} />
      <MapFlow shapeId={shapeId} />
      <ShowStates shapeId={shapeId} />
    </div>
  );
};
