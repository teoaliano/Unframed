import type { TLRecord } from "@tldraw/tlschema";
import type { AppKit, KitRef } from "@unframed/contracts";
import { asKit, documentKits, shapeKitId, useKitPrompt } from "@unframed/domain";

export interface UseKitChoice {
  readonly id?: string;
  readonly mode?: string;
}

export const useKitFor = async (
  records: ReadonlyArray<TLRecord>,
  sources: ReadonlyArray<string>,
  choice: UseKitChoice,
  find: (id: string) => Promise<AppKit | undefined>,
): Promise<{ readonly text: string; readonly kit: KitRef } | undefined> => {
  const kits = documentKits(records) ?? { defaultKit: null, kits: {} };
  const page = sources
    .map((id) => records.find((record) => record.id === id))
    .find((record): record is TLRecord & { props: { mode?: unknown } } => record?.typeName === "shape" && (record.type === "page" || record.type === "motion"));
  const pageKit = page === undefined ? null : shapeKitId(kits, page);
  const id = pageKit ?? choice.id ?? kits.defaultKit;
  if (id === null) return undefined;
  const kit = (await find(id)) ?? kits.kits[id];
  if (kit === undefined) return undefined;
  const mode = pageKit !== null && typeof page?.props.mode === "string" ? page.props.mode : choice.mode;
  return { text: useKitPrompt(asKit(kit), mode, kit.guidanceSummary), kit: { id: kit.id, name: kit.name, version: kit.version } };
};
