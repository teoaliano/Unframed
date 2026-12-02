import { OPEN_LINK_EVENT, type ArtifactShapeProps } from "@unframed/contracts";
import { artifactTitle, isArtifactKind, parseDesignLink, roomShapeId } from "@unframed/domain";
import type { Editor, TLShapeId } from "tldraw";
import type { EngineConnection } from "../rpc/engine.ts";
import { showError, showNotice } from "../toasts.tsx";
import type { ProjectActivation } from "./activation.ts";

export const LINK_COPY = {
  notALink: "That link is not an Unframed link.",
  noProject: "That project is not on this computer.",
  noPage: "That page is not in this project.",
  noShapes: "Those shapes are not in this project.",
  someShapes: "Some of those shapes are not in this project.",
  notOpened: "Unframed could not open that project.",
} as const;

const CANVAS_WAIT_MS = 20_000;

const inbox: string[] = [];
const inboxListeners = new Set<() => void>();

/** Listens for the links the desktop shell hands over, from before the app renders, so a cold start's link waits. */
export const installLinkInbox = (): void => {
  window.addEventListener(OPEN_LINK_EVENT, (event) => {
    const detail = (event as CustomEvent<unknown>).detail;
    if (typeof detail !== "string") return;
    inbox.push(detail);
    for (const listener of inboxListeners) listener();
  });
};

const canvases = new Map<string, Editor>();
const canvasListeners = new Set<() => void>();

/** The mounted canvas of a project, so a link can select on it. Answers the cleanup. */
export const registerCanvas = (project: string, editor: Editor): (() => void) => {
  canvases.set(project, editor);
  for (const listener of canvasListeners) listener();
  return () => {
    if (canvases.get(project) === editor) canvases.delete(project);
  };
};

const canvasOf = (project: string, timeoutMs: number): Promise<Editor | undefined> =>
  new Promise((resolve) => {
    const found = canvases.get(project);
    if (found) return resolve(found);
    const check = () => {
      const editor = canvases.get(project);
      if (!editor) return;
      done(editor);
    };
    const timer = setTimeout(() => done(undefined), timeoutMs);
    const done = (editor: Editor | undefined) => {
      clearTimeout(timer);
      canvasListeners.delete(check);
      resolve(editor);
    };
    canvasListeners.add(check);
  });

const focusShapes = (editor: Editor, ids: ReadonlyArray<TLShapeId>) => {
  editor.select(...ids);
  const bounds = editor.getSelectionPageBounds();
  if (bounds) editor.zoomToBounds(bounds, { targetZoom: 1, inset: 96, animation: { duration: 200 } });
};

/** Opens a design link: its project, then its page in the page's editor, or its shapes selected and in view. */
export const openDesignLink = async (text: string, engine: EngineConnection, activation: ProjectActivation): Promise<void> => {
  const link = parseDesignLink(text);
  if (link === undefined) return void showError(LINK_COPY.notALink);
  const { projects } = await engine.call("projects.list");
  if (!projects.includes(link.project)) return void showError(LINK_COPY.noProject);
  const before = activation.selectedTab();
  const wasOpen = activation.tabState().order.includes(link.project);
  const giveUp = async (message: string) => {
    showError(message);
    if (before === undefined || before === activation.selectedTab()) return;
    await activation.activate(before);
    if (!wasOpen) await activation.closeTab(link.project, { remember: false });
  };
  await activation.activate(link.project);
  if (link.kind === "project") return;
  const editor = await canvasOf(link.project, CANVAS_WAIT_MS);
  if (editor === undefined) return giveUp(LINK_COPY.notOpened);
  if (link.kind === "page") {
    const shape = editor.getShape(roomShapeId(link.shape) as TLShapeId);
    if (shape === undefined) return giveUp(LINK_COPY.noPage);
    if (!isArtifactKind(shape.type)) return focusShapes(editor, [shape.id]);
    return activation.openEditor(link.project, shape.id, { title: artifactTitle(shape.props as ArtifactShapeProps), kind: shape.type });
  }
  const found = link.shapes.map((id) => roomShapeId(id) as TLShapeId).filter((id) => editor.getShape(id) !== undefined);
  if (found.length === 0) return giveUp(LINK_COPY.noShapes);
  focusShapes(editor, found);
  if (found.length < link.shapes.length) showNotice(LINK_COPY.someShapes, "warning");
};

/** Opens each link the shell hands over, one at a time, once the saved tabs have loaded. */
export const followDesignLinks = (engine: EngineConnection, activation: ProjectActivation): (() => void) => {
  let busy = false;
  const next = () => {
    if (busy || inbox.length === 0 || !activation.tabState().loaded) return;
    busy = true;
    const text = inbox.shift()!;
    openDesignLink(text, engine, activation)
      .catch(() => showError(LINK_COPY.notOpened))
      .finally(() => {
        busy = false;
        next();
      });
  };
  inboxListeners.add(next);
  const stopTabs = activation.subscribe(next);
  next();
  return () => {
    inboxListeners.delete(next);
    stopTabs();
  };
};
