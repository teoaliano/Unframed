import type { KitPreset, LibraryEntry } from "@unframed/domain";
import { Check, SquareDashed } from "lucide-react";
import { useState } from "react";
import { Button } from "~/components/ui/button";
import { Menu, MenuGroup, MenuGroupLabel, MenuItem, MenuPopup, MenuRadioGroup, MenuRadioItem, MenuRadioItemIndicator, MenuSeparator, MenuTrigger } from "~/components/ui/menu";
import { useEngine } from "../context.ts";
import { systemKitPresets } from "../library/systemKits.ts";

const KitRow = ({ value, label }: { readonly value: string; readonly label: string }) => (
  <MenuRadioItem value={value} closeOnClick={false}>
    <span className="flex min-w-0 items-center gap-2">
      <span className="flex size-4 shrink-0 items-center justify-center">
        <MenuRadioItemIndicator>
          <Check aria-hidden />
        </MenuRadioItemIndicator>
      </span>
      <span title={label} className="min-w-0 flex-1 truncate">
        {label}
      </span>
    </span>
  </MenuRadioItem>
);

export const NewProjectMenu = ({ onCreate }: { readonly onCreate: (kit: KitPreset | undefined) => void }) => {
  const engine = useEngine();
  const [kits, setKits] = useState<ReadonlyArray<KitPreset>>([]);
  const [chosen, setChosen] = useState("");

  const load = async () => {
    const [shipped, library] = await Promise.all([
      systemKitPresets().catch(() => [] as ReadonlyArray<KitPreset>),
      engine.call("library.list").then(
        ({ presets }) => (presets as unknown as LibraryEntry[]).filter((entry): entry is KitPreset => entry.kind === "kit"),
        () => [] as KitPreset[],
      ),
    ]);
    setKits([...library, ...shipped]);
  };

  return (
    <Menu onOpenChange={(open) => open && void load()}>
      <MenuTrigger render={<Button size="sm" />}>New project</MenuTrigger>
      <MenuPopup align="end" sideOffset={6} className="max-w-80 min-w-64" aria-label="New project">
        <MenuGroup>
          <MenuGroupLabel>Kit</MenuGroupLabel>
          <MenuRadioGroup value={chosen} onValueChange={(value) => setChosen(String(value))}>
            <KitRow value="" label="None" />
            {kits.map((kit) => (
              <KitRow key={kit.id} value={kit.id} label={kit.name} />
            ))}
          </MenuRadioGroup>
        </MenuGroup>
        <MenuSeparator />
        <MenuGroup>
          <MenuGroupLabel>Start from</MenuGroupLabel>
          <MenuItem onClick={() => onCreate(kits.find((kit) => kit.id === chosen))}>
            <SquareDashed aria-hidden />
            Blank canvas
          </MenuItem>
        </MenuGroup>
      </MenuPopup>
    </Menu>
  );
};
