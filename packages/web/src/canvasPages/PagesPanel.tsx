import { CANVAS_PAGE_NAME_MAX, canvasPageKind, canvasPageLabel } from "@unframed/domain";
import { Copy, File, Pencil, Plus, Trash2 } from "lucide-react";
import { useRef, useState, type MouseEvent } from "react";
import { useEditor, type TLPage, type TLPageId } from "tldraw";
import { Button } from "~/components/ui/button";
import { Input } from "~/components/ui/input";
import { Menu, MenuItem, MenuPopup, MenuSeparator, MenuTrigger } from "~/components/ui/menu";
import { cn } from "~/lib/utils";
import { SidebarHeader } from "../chrome/Sidebar.tsx";
import { HitArea, Tip } from "../chrome/ui.tsx";
import {
  addCanvasPage,
  canDeleteCanvasPageIn,
  deleteCanvasPage,
  duplicateCanvasPage,
  openCanvasPage,
  renameCanvasPage,
  useCanvasPages,
  useCurrentCanvasPage,
} from "./pages.ts";

const PAGE_MENU_TRIGGER = "pages-row-menu-trigger";

const ROW_CLASS =
  "flex h-8 w-full min-w-0 cursor-pointer items-center gap-2 rounded-md px-2.5 text-left text-sm text-(--pages-panel-row-foreground) outline-none [transition:background-color_120ms_ease-out,color_120ms_ease-out] hover:bg-(--pages-panel-row-surface-hover) hover:text-(--pages-panel-row-foreground-current) focus-visible:ring-2 focus-visible:ring-(--border-focus) aria-[current=page]:bg-(--pages-panel-row-surface-current) aria-[current=page]:font-medium aria-[current=page]:text-(--pages-panel-row-foreground-current)";

const NameField = ({ page, onDone }: { readonly page: TLPage; readonly onDone: (typed: string | undefined) => void }) => {
  const [draft, setDraft] = useState(page.name);
  const settled = useRef(false);
  const finish = (typed: string | undefined) => {
    if (settled.current) return;
    settled.current = true;
    onDone(typed);
  };
  return (
    <Input
      aria-label="Page name"
      autoFocus
      size="compact"
      maxLength={CANVAS_PAGE_NAME_MAX}
      className={cn("min-w-0 flex-1", canvasPageKind(page.name) === "page" && "-ml-2")}
      data-testid="page-name-field"
      value={draft}
      onFocus={(event) => event.currentTarget.select()}
      onChange={(event) => setDraft(event.currentTarget.value)}
      onBlur={() => finish(draft)}
      onKeyDown={(event) => {
        if (event.key === "Enter") finish(draft);
        if (event.key === "Escape") finish(undefined);
      }}
    />
  );
};

const PageRow = ({
  page,
  current,
  renaming,
  onOpen,
  onRename,
  onRenamed,
  onMenu,
}: {
  readonly page: TLPage;
  readonly current: boolean;
  readonly renaming: boolean;
  readonly onOpen: () => void;
  readonly onRename: () => void;
  readonly onRenamed: (typed: string | undefined) => void;
  readonly onMenu: (event: MouseEvent) => void;
}) => {
  const kind = canvasPageKind(page.name);
  const label = canvasPageLabel(page.name);
  if (renaming)
    return (
      <li data-testid="canvas-page" data-page={page.id} data-kind={kind} className={cn("flex h-8 items-center gap-2", kind === "page" ? "px-2.5" : "px-0.5")}>
        {kind === "page" && <File aria-hidden className="size-4 shrink-0 text-(--pages-panel-row-icon)" />}
        <NameField page={page} onDone={onRenamed} />
      </li>
    );
  if (kind === "divider")
    return (
      <li data-testid="canvas-page" data-page={page.id} data-kind="divider" role="separator" aria-label="Divider" className="flex h-4 items-center px-2.5" onContextMenu={onMenu} onDoubleClick={onRename}>
        <span aria-hidden className="h-px flex-1 bg-(--pages-panel-divider)" />
      </li>
    );
  if (kind === "title")
    return (
      <li data-testid="canvas-page" data-page={page.id} data-kind="title" className="px-2.5 pt-3 pb-1 first:pt-1" onContextMenu={onMenu}>
        <h3 className="m-0 truncate text-xs font-medium text-(--pages-panel-title)" onDoubleClick={onRename}>
          {label}
        </h3>
      </li>
    );
  return (
    <li data-testid="canvas-page" data-page={page.id} data-kind="page" onContextMenu={onMenu}>
      {/* oxlint-disable-next-line react/forbid-elements -- a page row that opens the page, painted with the pages panel's own tokens */}
      <button
        type="button"
        aria-current={current ? "page" : undefined}
        className={ROW_CLASS}
        onClick={onOpen}
        onDoubleClick={onRename}
        onKeyDown={(event) => {
          if (event.key === "F2") onRename();
        }}
      >
        <File aria-hidden className={cn("size-4 shrink-0 text-(--pages-panel-row-icon)", current && "text-(--pages-panel-row-foreground-current)")} />
        <span className="min-w-0 flex-1 truncate">{label}</span>
      </button>
    </li>
  );
};

export const PagesPanel = () => {
  const editor = useEditor();
  const pages = useCanvasPages(editor);
  const current = useCurrentCanvasPage(editor);
  const [renaming, setRenaming] = useState<TLPageId>();
  const [menuFor, setMenuFor] = useState<{ readonly id: TLPageId; readonly anchor: { readonly getBoundingClientRect: () => DOMRect } }>();
  const menuPage = menuFor === undefined ? undefined : pages.find((page) => page.id === menuFor.id);

  const add = () => {
    const id = addCanvasPage(editor);
    if (id !== undefined) setRenaming(id);
  };

  const renamed = (id: TLPageId, typed: string | undefined) => {
    setRenaming(undefined);
    if (typed !== undefined) renameCanvasPage(editor, id, typed);
  };

  return (
    <>
      <SidebarHeader title="Pages">
        <Tip label="Add page">
          <Button variant="ghost" size="icon-sm" aria-label="Add page" onClick={add}>
            <Plus aria-hidden />
            <HitArea />
          </Button>
        </Tip>
      </SidebarHeader>
      <ul aria-label="Pages" data-testid="canvas-pages" className="m-0 flex min-h-0 list-none flex-col gap-px overflow-y-auto px-2 pb-2">
        {pages.map((page) => (
          <PageRow
            key={page.id}
            page={page}
            current={page.id === current}
            renaming={renaming === page.id}
            onOpen={() => openCanvasPage(editor, page.id)}
            onRename={() => setRenaming(page.id)}
            onRenamed={(typed) => renamed(page.id, typed)}
            onMenu={(event) => {
              event.preventDefault();
              const at = new DOMRect(event.clientX, event.clientY, 0, 0);
              setMenuFor({ id: page.id, anchor: { getBoundingClientRect: () => at } });
            }}
          />
        ))}
      </ul>
      <Menu modal={false} triggerId={PAGE_MENU_TRIGGER} open={menuPage !== undefined} onOpenChange={(open) => !open && setMenuFor(undefined)}>
        <MenuTrigger id={PAGE_MENU_TRIGGER} nativeButton={false} render={<span hidden />} />
        {menuFor && menuPage && (
          <MenuPopup anchor={menuFor.anchor} side="bottom" align="start" sideOffset={0} finalFocus={() => false} aria-label={`${canvasPageLabel(menuPage.name) || "Divider"} actions`}>
            <MenuItem onClick={() => setRenaming(menuPage.id)}>
              <Pencil aria-hidden />
              Rename
            </MenuItem>
            <MenuItem onClick={() => duplicateCanvasPage(editor, menuPage.id)}>
              <Copy aria-hidden />
              Duplicate
            </MenuItem>
            <MenuSeparator />
            <MenuItem variant="destructive" disabled={!canDeleteCanvasPageIn(editor, menuPage.id)} onClick={() => deleteCanvasPage(editor, menuPage.id)}>
              <Trash2 aria-hidden />
              Delete
            </MenuItem>
          </MenuPopup>
        )}
      </Menu>
    </>
  );
};
