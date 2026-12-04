import { fontsLine, fontsLineParts, kitSummary, type KitPreset, type LibraryEntry } from "@unframed/domain";
import { Check, Pencil, Plus } from "lucide-react";
import { useCallback, useEffect, useState } from "react";
import { useValue } from "tldraw";
import { Badge } from "~/components/ui/badge";
import { Button } from "~/components/ui/button";
import { Skeleton } from "~/components/ui/skeleton";
import { useCanvasDoc } from "../canvas/doc.ts";
import { SidebarHeader } from "../chrome/Sidebar.tsx";
import { HitArea, Tip } from "../chrome/ui.tsx";
import { useEngine } from "../context.ts";
import { systemKitPresets } from "../library/systemKits.ts";
import { useLibraryKit } from "./KitApply.tsx";
import { kitOf } from "./kitRoom.ts";
import { kitUi } from "./state.ts";

const Swatches = ({ colours, label }: { readonly colours: ReadonlyArray<string>; readonly label: string }) => (
  <span className="flex w-20 shrink-0">
    {colours.length === 0 ? (
      <span aria-hidden className="block h-8 w-2.5 shrink-0 rounded-md border border-dashed border-(--kit-panel-swatch-border)" />
    ) : (
      <span role="img" aria-label={label} data-testid="kit-swatches" className="flex shrink-0 overflow-hidden rounded-md border border-(--kit-panel-swatch-border)">
        {colours.map((colour) => (
          <span key={colour} data-swatch={colour} className="block h-8 w-2.5" style={{ background: colour }} />
        ))}
      </span>
    )}
  </span>
);

const KitName = ({ name, fonts }: { readonly name: string; readonly fonts: ReadonlyArray<string> }) => {
  const { names, more } = fontsLineParts(fonts);
  return (
    <Tip label={`${name} · ${fontsLine(fonts)}`} side="right">
      <span className="min-w-0">
        <span className="block truncate text-sm text-(--kit-panel-row-title)">{name}</span>
        <span className="flex min-w-0 text-xs text-(--kit-panel-row-meta)">
          <span className="min-w-0 truncate">{names}</span>
          {more !== "" && <span className="shrink-0 whitespace-pre">{more}</span>}
        </span>
      </span>
    </Tip>
  );
};

const SectionLabel = ({ id, children }: { readonly id: string; readonly children: string }) => (
  <h3 id={id} className="m-0 px-2 pt-1 pb-1 text-2xs font-medium tracking-wide text-(--kit-panel-section-label) uppercase">
    {children}
  </h3>
);

const useLibraryKits = () => {
  const engine = useEngine();
  const [kits, setKits] = useState<ReadonlyArray<KitPreset>>();
  const [failure, setFailure] = useState(false);
  const load = useCallback(async () => {
    const shipped = await systemKitPresets().catch(() => []);
    try {
      const { presets } = await engine.call("library.list");
      const own = (presets as unknown as LibraryEntry[]).filter((entry): entry is KitPreset => entry.kind === "kit");
      setKits([...own, ...shipped]);
      setFailure(false);
    } catch {
      setKits(shipped);
      setFailure(true);
    }
  }, [engine]);
  return [kits, failure, load] as const;
};

/** The Design system section of the sidebar: the project's kit at a glance, and the library's kits to apply. */
export const KitPanel = () => {
  const doc = useCanvasDoc();
  const kit = useValue("kit", () => kitOf(doc), [doc]);
  const dialogOpen = useValue("kit dialog open", () => kitUi(doc).get().open, [doc]);
  const [library, failure, load] = useLibraryKits();
  const [apply, replaceDialog] = useLibraryKit(doc);
  useEffect(() => {
    if (!dialogOpen) void load();
  }, [dialogOpen, load]);

  const openDialog = () => kitUi(doc).update((state) => ({ ...state, open: true }));
  const summary = kit === null ? undefined : kitSummary(kit);
  const appliedId = kit?.from?.presetId;

  return (
    <div className="flex min-h-0 flex-1 flex-col" data-testid="kit-panel">
      <SidebarHeader title="Design system">
        <Tip label="Edit kit">
          <Button variant="ghost" size="icon-sm" aria-label="Edit kit" onClick={openDialog}>
            <Pencil />
            <HitArea />
          </Button>
        </Tip>
      </SidebarHeader>
      <div className="min-h-0 flex-1 overflow-y-auto px-1.5 pb-3">
        <section aria-labelledby="kit-panel-project">
          <SectionLabel id="kit-panel-project">This project</SectionLabel>
          {kit === null || summary === undefined ? (
            <div data-testid="kit-panel-empty" className="grid justify-items-start gap-2 px-2 py-3">
              <p className="m-0 text-sm text-(--kit-panel-empty)">This project has no kit yet. Make one, import one, or apply one from the library.</p>
              <Button variant="outline" size="xs" onClick={openDialog}>
                <Plus /> Make a kit
              </Button>
            </div>
          ) : (
            <div
              data-testid="kit-panel-current"
              className="grid grid-cols-[auto_1fr] items-center gap-x-2.5 rounded-lg bg-(--kit-panel-current-surface) px-2 py-2 outline -outline-offset-1 outline-(--kit-panel-current-border)"
            >
              <Swatches colours={summary.swatches} label={`${kit.name} colours`} />
              <KitName name={kit.name} fonts={summary.fonts} />
            </div>
          )}
        </section>
        <section aria-labelledby="kit-panel-library" className="mt-3">
          <SectionLabel id="kit-panel-library">From the library</SectionLabel>
          {library === undefined ? (
            <div aria-busy="true" aria-label="Loading kits" className="grid gap-2 px-2 py-2">
              <Skeleton className="h-8 w-full" />
              <Skeleton className="h-8 w-full" />
              <Skeleton className="h-8 w-full" />
            </div>
          ) : (
            <>
              {failure && <p className="m-0 px-2 py-1 text-xs text-(--kit-panel-empty)">Your own kits could not be read. The shipped ones are below.</p>}
              {library.length === 0 ? (
                <p className="m-0 px-2 py-3 text-sm text-(--kit-panel-empty)">No kits in the library yet.</p>
              ) : (
                <ul className="m-0 list-none p-0">
                  {library.map((preset) => {
                    const each = kitSummary(preset.kit);
                    return (
                      <li key={preset.id} data-kit={preset.id}>
                        <div className="grid grid-cols-[auto_1fr_auto] items-center gap-x-2.5 rounded-md px-2 py-2 [transition:background-color_120ms_ease-out] hover:bg-(--kit-panel-row-surface-hover)">
                          <Swatches colours={each.swatches} label={`${preset.name} colours`} />
                          <KitName name={preset.name} fonts={each.fonts} />
                          {appliedId === preset.id ? (
                            <Badge variant="success" size="sm">
                              <Check aria-hidden /> Applied
                            </Badge>
                          ) : (
                            <Button variant="ghost" size="xs" aria-label={`Apply ${preset.name}`} onClick={() => apply(preset)}>
                              Apply
                            </Button>
                          )}
                        </div>
                      </li>
                    );
                  })}
                </ul>
              )}
            </>
          )}
        </section>
      </div>
      {replaceDialog}
    </div>
  );
};
