import type { TLRecord } from "@tldraw/tlschema";
import type { KitDefinition, KitEntry } from "@unframed/contracts";
import type { ShapeKit } from "@unframed/domain";
import type { CanvasChange } from "../canvas/rooms.ts";

export interface AgentKits {
  readonly forWrite: (project: string, records: ReadonlyArray<TLRecord>, target: TLRecord | undefined, html: string) => Promise<{ html: string; kit: ShapeKit } | undefined>;
  readonly list: () => Promise<KitEntry[]>;
  readonly find: (id: string) => Promise<KitEntry | undefined>;
  readonly setDraft: (id: string, kit: KitDefinition) => Promise<KitEntry>;
  readonly pageKitChange: (project: string, shapeId: string, id: string | null, mode?: string) => Promise<{ change: CanvasChange; before: TLRecord; after: TLRecord; kit: ShapeKit; file: string }>;
}
