import { mayBeGroupMember } from "./grouping.ts";
import { presetCase, PRESET_SPLIT_MESSAGE } from "./presetRules.ts";
import { PIN_LIMIT, PIN_LIMIT_MESSAGE } from "./artifacts/artifactRules.ts";
import type { Features } from "./features.ts";

/** What the menu rules need to know about a shape. `file` is its project file, when it has one. */
export interface MenuShape {
  readonly id: string;
  readonly type: string;
  readonly ref?: string;
  readonly file?: string;
  /** A video filled with an `https://` link: filled, but with no file to reveal. */
  readonly link?: boolean;
  /** A prompt that is a text result (spec 05). */
  readonly textResult?: boolean;
  /** A prompt shown as a text box: a frame with a scrolling card. */
  readonly textBox?: boolean;
  /** The group this shape is a member of. */
  readonly parent?: string;
  /** A group with a standing recipe (spec 06). */
  readonly recipe?: boolean;
  /** A page or motion that has a file (spec 09). Its `file` is that file. */
  readonly filledArtifact?: boolean;
  readonly live?: boolean;
  readonly navigated?: boolean;
}

export type MenuTarget = { readonly kind: "canvas" } | { readonly kind: "shape"; readonly shape: MenuShape };

export interface MenuInput {
  readonly target: MenuTarget;
  /** The selection after the right-click rule: an unselected shape is selected alone first. */
  readonly selection: ReadonlyArray<MenuShape>;
  /** The clipboard holds tldraw content, a picture, a clip or text. */
  readonly clipboard: boolean;
  /** Spec 06 has registered the Add to library handler. */
  readonly libraryRegistered: boolean;
  readonly platform: string;
  /** Spec 09: the artifacts this project has pinned with "Keep playing". */
  readonly pinned?: ReadonlyArray<string>;
  readonly device?: boolean;
  readonly features: Features;
}

export type EditAction = "cut" | "copy" | "paste" | "group" | "ungroup";
export type AddAction = "add-prompt" | "add-text-box" | "add-image" | "add-video" | "add-audio" | "add-group" | "add-node" | "add-page" | "add-motion";

export type MenuItem =
  | { readonly action: "reveal"; readonly label: string; readonly files: ReadonlyArray<string> }
  /** The file's absolute path, which the engine answers, as text on the clipboard. */
  | { readonly action: "copy-path"; readonly label: string; readonly file: string }
  | { readonly action: "copy-as-image"; readonly label: string }
  | { readonly action: "copy-ref"; readonly label: string; readonly ref: string }
  | { readonly action: "copy-link"; readonly label: string; readonly link: ShapeLinkTarget }
  /** Opens the name field in the right-clicked shape's label; F2 does the same for the one selected shape. */
  | { readonly action: "rename"; readonly label: string; readonly shortcut: string }
  /** Spec 05: a plain prompt with a text result's text, beside it, so its `@` tokens resolve. */
  | { readonly action: "copy-as-prompt"; readonly label: string }
  /** The clicked prompt or text box, with every selected one of the same kind, turned into the other. */
  | { readonly action: "convert-to-text-box" | "convert-to-prompt"; readonly label: string; readonly shapes: ReadonlyArray<string> }
  | { readonly action: EditAction; readonly label: string; readonly shortcut: string }
  /** Spec 06: a recipe group back to a plain group. */
  | { readonly action: "clear-recipe"; readonly label: string }
  /** Spec 09: pins a filled artifact so it keeps running; disabled at three, saying why. */
  | { readonly action: "keep-playing"; readonly label: string; readonly checked: boolean; readonly disabled?: boolean; readonly tooltip?: string }
  /** Spec 06: shown for any selection, disabled when it cannot become one group. */
  | { readonly action: "add-to-library"; readonly label: string; readonly disabled?: boolean; readonly tooltip?: string }
  | { readonly action: "reset-screen"; readonly label: string }
  | { readonly action: "keep-screen-page"; readonly label: string }
  | { readonly action: AddAction; readonly label: string };

export const KEEP_SCREEN_PAGE = "Keep this page";

export type ShapeLinkTarget = { readonly kind: "page"; readonly shape: string } | { readonly kind: "shapes"; readonly shapes: ReadonlyArray<string> };

export const shapeLinkTarget = (clicked: MenuShape, selection: ReadonlyArray<MenuShape>): ShapeLinkTarget => {
  if (selection.length > 1 && selection.some((shape) => shape.id === clicked.id)) return { kind: "shapes", shapes: selection.map((shape) => shape.id) };
  return clicked.type === "page" ? { kind: "page", shape: clicked.id } : { kind: "shapes", shapes: [clicked.id] };
};

export type MenuSectionId = "screen" | "image" | "reference" | "artifact" | "edit" | "library" | "inputs" | "artifacts";

export interface MenuSection {
  readonly section: MenuSectionId;
  readonly heading: string;
  readonly items: ReadonlyArray<MenuItem>;
}

/** The OS file manager's reveal item, with ` (<n>)` when it reveals more than one file. */
export const revealLabel = (platform: string, count: number): string => {
  const label = platform === "darwin" ? "Reveal in Finder" : platform === "win32" ? "Show in Explorer" : "Show in file manager";
  return count > 1 ? `${label} (${count})` : label;
};

const KEYS: Record<EditAction, string> = { cut: "X", copy: "C", paste: "V", group: "G", ungroup: "G" };

export const shortcutHint = (action: EditAction, platform: string): string => {
  const mac = platform === "darwin";
  const shift = action === "ungroup";
  if (mac) return `${shift ? "⇧" : ""}⌘${KEYS[action]}`;
  return `Ctrl+${shift ? "⇧" : ""}${KEYS[action]}`;
};

const EDIT_LABELS: Record<EditAction, string> = { cut: "Cut", copy: "Copy", paste: "Paste", group: "Group", ungroup: "Ungroup" };

const INPUT_ITEMS: ReadonlyArray<{ action: AddAction; label: string }> = [
  { action: "add-prompt", label: "Prompt" },
  { action: "add-text-box", label: "Text box" },
  { action: "add-image", label: "Image" },
  { action: "add-video", label: "Video" },
  { action: "add-audio", label: "Audio" },
  { action: "add-group", label: "Group" },
  { action: "add-node", label: "Node" },
];

export const inputItems = (features: Features): ReadonlyArray<{ action: AddAction; label: string }> =>
  features.has("nodes") ? INPUT_ITEMS : INPUT_ITEMS.filter((item) => item.action !== "add-node");

export const ARTIFACT_ITEMS: ReadonlyArray<{ action: AddAction; label: string }> = [
  { action: "add-page", label: "Page" },
  { action: "add-motion", label: "Motion" },
];

/** Add to library: enabled when the selection can become one group; otherwise shown disabled, with the reason when there is one. */
const libraryItem = (selection: ReadonlyArray<MenuShape>, features: Features): MenuItem => {
  const found = presetCase(features.has("nodes") ? selection : selection.filter((shape) => shape.type !== "node" && shape.type !== "wire"));
  if (found.kind === "split") return { action: "add-to-library", label: "Add to library", disabled: true, tooltip: PRESET_SPLIT_MESSAGE };
  if (found.kind === "empty") return { action: "add-to-library", label: "Add to library", disabled: true };
  return { action: "add-to-library", label: "Add to library" };
};

const isFilledMedia = (shape: MenuShape): boolean =>
  (shape.type === "image" || shape.type === "video" || shape.type === "audio") && shape.file !== undefined;

const isFilledArtifact = (shape: MenuShape): boolean => shape.filledArtifact === true && shape.file !== undefined;

/** Reveal for every selected shape of the clicked one's kind, else the clicked one alone; then the clicked one's path. */
const fileItems = (clicked: MenuShape, selection: ReadonlyArray<MenuShape>, sameKind: (shape: MenuShape) => boolean, platform: string): MenuItem[] => {
  const selectedFiles = selection.filter(sameKind).map((shape) => shape.file!);
  const files = selectedFiles.length > 0 ? selectedFiles : [clicked.file!];
  return [
    { action: "reveal", label: revealLabel(platform, files.length), files },
    { action: "copy-path", label: "Copy path", file: clicked.file! },
  ];
};

/**
 * The Unframed sections of the right-click menu, in order, each only when it has an
 * item. An item that would do nothing is left out, never greyed.
 */
export const contextMenu = (input: MenuInput): MenuSection[] => {
  const { target, selection, platform } = input;
  const clicked = target.kind === "shape" ? target.shape : undefined;
  const sections: MenuSection[] = [];
  const add = (section: MenuSectionId, heading: string, items: MenuItem[]) => {
    if (items.length > 0) sections.push({ section, heading, items });
  };

  const files = (shape: MenuShape, sameKind: (other: MenuShape) => boolean): MenuItem[] =>
    input.device === true ? [] : fileItems(shape, selection, sameKind, platform);

  if (clicked?.type === "screen" && clicked.live === true && input.features.has("repositories"))
    add("screen", "Screen", [{ action: "reset-screen", label: "Reset" }, ...(clicked.navigated === true ? [{ action: "keep-screen-page" as const, label: KEEP_SCREEN_PAGE }] : [])]);

  const imageItems: MenuItem[] = [];
  if (clicked && isFilledMedia(clicked)) imageItems.push(...files(clicked, isFilledMedia));
  if (clicked && clicked.type === "image" && clicked.file !== undefined) {
    imageItems.push({ action: "copy-as-image", label: "Copy as image" });
  }
  add("image", clicked?.type === "video" ? "Video" : clicked?.type === "audio" ? "Audio" : "Image", imageItems);

  const pinned = input.pinned ?? [];
  if (clicked?.filledArtifact) {
    const checked = pinned.includes(clicked.id);
    add("artifact", clicked.type === "motion" ? "Motion" : "Page", [
      checked || pinned.length < PIN_LIMIT
        ? { action: "keep-playing", label: "Keep playing", checked }
        : { action: "keep-playing", label: "Keep playing", checked, disabled: true, tooltip: PIN_LIMIT_MESSAGE },
      ...(isFilledArtifact(clicked) ? files(clicked, isFilledArtifact) : []),
    ]);
  }

  const referenceItems: MenuItem[] = [];
  if (clicked?.ref !== undefined) {
    referenceItems.push(
      { action: "copy-ref", label: `Copy @${clicked.ref}`, ref: clicked.ref },
      { action: "copy-link", label: "Copy link", link: shapeLinkTarget(clicked, selection) },
      { action: "rename", label: "Rename", shortcut: "F2" },
    );
  }
  if (clicked?.type === "text" && clicked.textResult) referenceItems.push({ action: "copy-as-prompt", label: "Copy as prompt" });
  if (clicked?.type === "text") {
    const boxed = clicked.textBox === true;
    const sameKind = (shape: MenuShape) => shape.type === "text" && (shape.textBox === true) === boxed;
    const shapes = selection.some((shape) => shape.id === clicked.id) ? selection.filter(sameKind).map((shape) => shape.id) : [clicked.id];
    referenceItems.push(boxed ? { action: "convert-to-prompt", label: "Convert to prompt", shapes } : { action: "convert-to-text-box", label: "Convert to text box", shapes });
  }
  add("reference", "Reference", referenceItems);

  const edit = (action: EditAction): MenuItem => ({ action, label: EDIT_LABELS[action], shortcut: shortcutHint(action, platform) });
  const editItems: MenuItem[] = [];
  const something = selection.length > 0 || clicked !== undefined;
  if (something) editItems.push(edit("cut"), edit("copy"));
  if (input.clipboard) editItems.push(edit("paste"));
  if (selection.some((shape) => mayBeGroupMember(shape.type))) editItems.push(edit("group"));
  if (clicked?.type === "frame" || selection.some((shape) => shape.type === "frame")) editItems.push(edit("ungroup"));
  if (clicked?.type === "frame" && clicked.recipe) editItems.push({ action: "clear-recipe", label: "Clear recipe" });
  add("edit", "Edit", editItems);

  add("library", "Library", input.libraryRegistered && selection.length > 0 ? [libraryItem(selection, input.features)] : []);

  if (target.kind === "canvas") {
    add("inputs", "Inputs", [...inputItems(input.features)]);
    add("artifacts", "Artifacts", [...ARTIFACT_ITEMS]);
  }
  return sections;
};
