import { libraryMatches, type LibraryControls, type LibraryEntry } from "@unframed/domain";
import { Ellipsis, Maximize2, Search, Trash2 } from "lucide-react";
import { useState } from "react";
import { Alert } from "~/components/ui/alert";
import { Button } from "~/components/ui/button";
import { InputGroup, InputGroupAddon, InputGroupInput } from "~/components/ui/input-group";
import { Menu, MenuItem, MenuPopup, MenuTrigger } from "~/components/ui/menu";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "~/components/ui/select";
import { SidebarHeader } from "../chrome/Sidebar.tsx";
import { HitArea, Tip } from "../chrome/ui.tsx";
import { useFeature } from "../features.ts";
import { useLibraryEntries } from "./entries.ts";
import { Chip, CHIPS, usePresetDelete } from "./parts.tsx";

type Type = LibraryControls["type"];

const NO_MATCH_MESSAGE = "Nothing matches. Try another type or clear the search.";
const EMPTY_MESSAGE = "Your library is empty. Select a group on the canvas and choose Add to library to keep it here.";
const HINT = "Click a preset to place it on the canvas.";

const Row = ({ preset, onAdd, onDelete }: { readonly preset: LibraryEntry; readonly onAdd: (preset: LibraryEntry) => void; readonly onDelete: (preset: LibraryEntry) => void }) => {
  const Icon = CHIPS[preset.kind]!.Icon;
  return (
    <li className="group/row relative" data-testid="panel-preset" data-preset={preset.id}>
      <Tip label={preset.name} side="right">
        {/* oxlint-disable-next-line react/forbid-elements -- a two-line list row with an icon tile, not a kit button */}
        <button
          type="button"
          className={`grid w-full cursor-pointer grid-cols-[auto_minmax(0,1fr)] items-center gap-x-2.5 rounded-md py-2 pl-2 text-left outline-none [transition:background-color_120ms_ease-out] hover:bg-(--library-panel-row-surface-hover) focus-visible:ring-2 focus-visible:ring-(--border-focus) ${preset.source === "user" ? "pr-9" : "pr-2"}`}
          onClick={() => onAdd(preset)}
        >
          <span className="row-span-2 grid size-8 place-items-center rounded-md border border-(--library-panel-thumb-border) bg-(--library-panel-thumb-surface) text-(--library-panel-thumb-foreground)">
            <Icon aria-hidden className="size-4" />
          </span>
          <span className="min-w-0 truncate text-sm text-(--library-panel-row-title)" data-testid="preset-name">
            {preset.name}
          </span>
          <span className="flex min-w-0 items-center gap-1.5">
            <Chip kind={preset.kind} size="sm" />
            {preset.source === "system" && <Chip kind="system" size="sm" />}
            {preset.summary !== "" && <span className="min-w-0 truncate text-xs text-(--library-panel-row-meta)">{preset.summary}</span>}
          </span>
        </button>
      </Tip>
      {preset.source === "user" && (
        <span className="absolute top-1/2 right-1.5 -translate-y-1/2 opacity-0 group-focus-within/row:opacity-100 group-hover/row:opacity-100 has-data-[popup-open]:opacity-100 pointer-coarse:opacity-100">
          <Menu modal={false}>
            <MenuTrigger render={<Button variant="ghost" size="icon-xs" />} aria-label={`${preset.name} actions`}>
              <Ellipsis aria-hidden />
            </MenuTrigger>
            <MenuPopup align="end">
              <MenuItem variant="destructive" onClick={() => onDelete(preset)}>
                <Trash2 aria-hidden />
                Delete
              </MenuItem>
            </MenuPopup>
          </Menu>
        </span>
      )}
    </li>
  );
};

/** The Library in the sidebar: search and a type filter over every preset, one click to place one; the full library opens as the dialog. */
export const LibraryPanel = ({ onAdd, onOpenFull }: { readonly onAdd: (preset: LibraryEntry) => void; readonly onOpenFull: () => void }) => {
  const { entries, loaded, readFailure } = useLibraryEntries();
  const [query, setQuery] = useState("");
  const [type, setType] = useState<Type>("all");
  const [askDelete, deleteDialog] = usePresetDelete();
  const nodesOn = useFeature("nodes");
  const types: ReadonlyArray<{ readonly value: Type; readonly label: string }> = [
    { value: "all", label: "All" },
    { value: "recipe", label: "Recipes" },
    { value: "group", label: "Groups" },
    ...(nodesOn ? [{ value: "flow" as const, label: "Flows" }] : []),
    { value: "kit", label: "Kits" },
  ];
  const shown = libraryMatches(entries, { query, type, source: "any", sort: "newest" });

  return (
    <div className="flex min-h-0 flex-1 flex-col" data-testid="library-panel">
      <SidebarHeader title="Library">
        <Tip label="Open full library">
          <Button variant="ghost" size="icon-sm" aria-label="Open full library" onClick={onOpenFull}>
            <Maximize2 aria-hidden />
            <HitArea />
          </Button>
        </Tip>
      </SidebarHeader>
      <div className="flex items-center gap-2 px-3 pb-2">
        <InputGroup className="min-w-0 flex-1">
          <InputGroupAddon>
            <Search aria-hidden />
          </InputGroupAddon>
          <InputGroupInput aria-label="Search presets" placeholder="Search presets…" value={query} onChange={(event) => setQuery(event.target.value)} />
        </InputGroup>
        <Select items={types} value={type} onValueChange={(value) => value && setType(value as Type)}>
          <SelectTrigger aria-label="Type" className="w-auto min-w-24">
            <SelectValue />
          </SelectTrigger>
          <SelectPopup alignItemWithTrigger={false}>
            {types.map((each) => (
              <SelectItem key={each.value} value={each.value}>
                {each.label}
              </SelectItem>
            ))}
          </SelectPopup>
        </Select>
      </div>
      {readFailure !== undefined && (
        <div className="px-3 pb-2">
          <Alert variant="error">Your presets could not be read: {readFailure}</Alert>
        </div>
      )}
      <div className="min-h-0 flex-1 overflow-y-auto px-1.5 pb-3" data-scrolls="true">
        {!loaded ? null : entries.length === 0 ? (
          <p className="m-0 px-3 py-6 text-center text-sm text-(--library-panel-empty)">{EMPTY_MESSAGE}</p>
        ) : shown.length === 0 ? (
          <p className="m-0 px-3 py-6 text-center text-sm text-(--library-panel-empty)">{NO_MATCH_MESSAGE}</p>
        ) : (
          <ul className="m-0 list-none p-0" aria-label="Presets">
            {shown.map((preset) => (
              <Row key={preset.id} preset={preset} onAdd={onAdd} onDelete={askDelete} />
            ))}
          </ul>
        )}
      </div>
      <p className="m-0 border-t border-(--library-panel-footer-border) px-3.5 py-2 text-xs text-(--library-panel-footer-foreground)">{HINT}</p>
      {deleteDialog}
    </div>
  );
};
