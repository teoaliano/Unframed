import { randomUUID } from "node:crypto";
import {
  KIT_OPS_DESCRIPTION,
  KIT_READ_DESCRIPTION,
  KIT_READ_V2_DESCRIPTION,
  KIT_V2_ARGUMENTS,
  KIT_WRITE_DESCRIPTION,
  KIT_WRITE_V2_DESCRIPTION,
  PAGE_KIT_DESCRIPTION,
  PLAN_NO_WRITES_MESSAGE,
  applyKitOps,
  asKit,
  cssName,
  documentKits,
  kitUses,
  resolve,
  roomShapeId,
  shapeKitId,
  type ActivityInput,
  type InteractionMode,
  type Kit,
  type KitOp,
} from "@unframed/domain";
import type { KitEntry } from "@unframed/contracts";
import type { AgentKits } from "./agentKits.ts";
import type { TLRecord } from "@tldraw/tlschema";
import type { Applied, CanvasChange, ChangeOrigin } from "../canvas/rooms.ts";
import { refusal, type McpBinding, type McpTool, type ToolAnswer } from "../agent/mcp.ts";
import { kitOf } from "./tokensFile.ts";
import { changedKitParts } from "./kitTurn.ts";
import type { TurnChanges } from "../agent/turnChanges.ts";

interface KitToolContext {
  readonly read: (project: string) => Promise<ReadonlyArray<TLRecord>>;
  readonly apply: (project: string, change: CanvasChange, origin: ChangeOrigin) => Promise<Applied>;
  readonly chatTurn: (project: string, chatId: string) => { turnCount: number | undefined; turnId: string | undefined; interactionMode: InteractionMode };
  readonly activity: (project: string, chatId: string, activity: ActivityInput) => void;
  readonly turnChanges: (project: string) => Promise<TurnChanges>;
  readonly kits?: AgentKits | undefined;
}

const DOCUMENT_ID = "document:document";

export const kitReadAnswer = (kit: Kit | null) => {
  if (kit === null) return { kit: null };
  const defaultMode = kit.modes[0]!;
  return {
    name: kit.name,
    modes: kit.modes,
    defaultMode,
    tokens: kit.tokens.map((token) => {
      const aliasOf = typeof token.value === "string" && /^\{.+\}$/.test(token.value) ? token.value.slice(1, -1) : undefined;
      const resolved = aliasOf === undefined ? undefined : resolve(kit, token.path, defaultMode);
      return {
        path: token.path,
        css: cssName(token.path),
        type: token.type,
        ...(token.value === undefined ? {} : { value: token.value }),
        ...(token.values === undefined ? {} : { values: token.values }),
        ...(aliasOf === undefined ? {} : { aliasOf, resolved }),
        ...(token.description === undefined ? {} : { description: token.description }),
        ...(token.formerNames === undefined ? {} : { formerNames: token.formerNames }),
      };
    }),
    ...(kit.guidance === undefined ? {} : { guidance: kit.guidance }),
    ...(kit.from === undefined ? {} : { from: { library: kit.from.presetId, revision: kit.from.revision } }),
  };
};

const isArtifactShape = (record: TLRecord): boolean => record.typeName === "shape" && (record.type === "page" || record.type === "motion");

const modeMoves = (records: ReadonlyArray<TLRecord>, ops: ReadonlyArray<KitOp>): TLRecord[] => {
  const renames = new Map<string, string>();
  for (const op of ops) if (op.op === "renameMode") renames.set(op.name, op.to);
  if (renames.size === 0) return [];
  const puts: TLRecord[] = [];
  for (const record of records) {
    if (!isArtifactShape(record)) continue;
    const mode = (record as { props: { mode?: unknown } }).props.mode;
    if (typeof mode !== "string" || !renames.has(mode)) continue;
    puts.push({ ...record, props: { ...(record as { props: object }).props, mode: renames.get(mode)! } } as unknown as TLRecord);
  }
  return puts;
};

export class KitTools {
  private readonly context: KitToolContext;

  constructor(context: KitToolContext) {
    this.context = context;
  }

  async read(binding: McpBinding, args: Record<string, unknown> = {}): Promise<ToolAnswer> {
    if (this.context.kits !== undefined) return this.readV2(this.context.kits, binding, args);
    const kit = kitOf(await this.context.read(binding.project));
    return { value: kitReadAnswer(kit) };
  }

  async write(binding: McpBinding, args: Record<string, unknown>): Promise<ToolAnswer> {
    const { context } = this;
    const turn = context.chatTurn(binding.project, binding.chatId);
    if (turn.interactionMode === "plan") return refusal(PLAN_NO_WRITES_MESSAGE);
    if (context.kits !== undefined) return this.writeV2(context.kits, binding, args, turn.turnId);
    if (!Array.isArray(args.ops)) return refusal("ops must be a list of kit operations");
    const ops = args.ops as KitOp[];
    if (ops.some((op) => op.op === "remove")) return refusal("Deleting the kit is the person's to do, in the Kit dialog.");
    const records = await context.read(binding.project);
    const before = kitOf(records);
    const result = applyKitOps(before, ops);
    if (!result.ok) return { value: { error: `op ${result.op}: ${result.refusal}` }, isError: true };
    if (result.kit === null) return refusal("The kit cannot be removed by a write.");
    const document = records.find((record) => record.id === DOCUMENT_ID) ?? { id: DOCUMENT_ID, typeName: "document", gridSize: 10, name: "", meta: {} };
    const meta = document.meta as Record<string, unknown>;
    const unframed = (meta.unframed ?? {}) as Record<string, unknown>;
    const next = { ...document, meta: { ...meta, unframed: { ...unframed, kit: result.kit } } } as unknown as TLRecord;
    const puts = [next, ...modeMoves(records, ops)];
    let applied: Applied;
    try {
      applied = await context.apply(binding.project, { put: puts, remove: [] }, { kind: "server", id: `chat:${binding.chatId}` });
    } catch (failure) {
      return refusal(failure instanceof Error && failure.message.trim() !== "" ? failure.message : "the kit could not be written");
    }
    if (turn.turnCount !== undefined) {
      const parts = changedKitParts(before, result.kit);
      const shapesBefore = new Map<string, TLRecord | undefined>();
      const shapesAfter = new Map<string, TLRecord | undefined>();
      for (const put of puts) {
        if (put.typeName !== "shape") continue;
        shapesBefore.set(put.id as string, records.find((record) => record.id === put.id));
        shapesAfter.set(put.id as string, put);
      }
      (await context.turnChanges(binding.project)).record(
        binding.chatId,
        turn.turnCount,
        new Map([...parts.before, ...shapesBefore]),
        new Map([...parts.after, ...shapesAfter]),
        applied.clock,
      );
    }
    context.activity(binding.project, binding.chatId, {
      id: `kit:${randomUUID()}`,
      tone: "tool",
      kind: "kit.written",
      summary: before === null ? "Created the kit" : "Updated the kit",
      payload: { kit: { name: result.kit.name, tokens: result.kit.tokens.length, modes: result.kit.modes } },
      turnId: turn.turnId ?? null,
      createdAt: new Date().toISOString(),
    });
    return { value: { ok: true, tokens: result.kit.tokens.length, modes: result.kit.modes, clock: applied.clock } };
  }

  private async named(kits: AgentKits, wanted: unknown): Promise<KitEntry | undefined> {
    if (typeof wanted !== "string" || wanted.trim() === "") return undefined;
    const byId = await kits.find(wanted.trim());
    if (byId !== undefined) return byId;
    const lower = wanted.trim().toLowerCase();
    return (await kits.list()).find((kit) => kit.name.toLowerCase() === lower);
  }

  private async readV2(kits: AgentKits, binding: McpBinding, args: Record<string, unknown>): Promise<ToolAnswer> {
    const records = await this.context.read(binding.project);
    const project = documentKits(records) ?? { defaultKit: null, kits: {} };
    let id = project.defaultKit;
    if (typeof args.page === "string" && args.page.trim() !== "") {
      const shape = records.find((record) => record.id === roomShapeId(args.page as string));
      if (shape === undefined || shape.typeName !== "shape" || (shape.type !== "page" && shape.type !== "motion")) return refusal(`no page or motion ${args.page}`);
      id = shapeKitId(project, shape);
    }
    const uses = kitUses(records, project);
    const listed = new Set([...Object.keys(project.kits)]);
    const used = [...listed].map((kitId) => {
      const copy = project.kits[kitId]!;
      return { id: kitId, name: copy.name, version: copy.version, pages: uses.find((use) => use.id === kitId)?.pages ?? 0, default: kitId === project.defaultKit };
    });
    const entry = id === null ? undefined : (await kits.find(id)) ?? project.kits[id];
    if (entry === undefined) return { value: { kit: null, kits: used } };
    return { value: { id: entry.id, version: entry.version, ...kitReadAnswer(asKit(entry)), kits: used } };
  }

  private async writeV2(kits: AgentKits, binding: McpBinding, args: Record<string, unknown>, turnId: string | undefined): Promise<ToolAnswer> {
    if (!Array.isArray(args.ops)) return refusal("ops must be a list of kit operations");
    const ops = args.ops as KitOp[];
    if (ops.some((op) => op.op === "remove" || op.op === "create")) return refusal("Making or deleting a kit is the person's to do, in the Design system rail.");
    let target: KitEntry | undefined;
    if (args.kit === undefined || args.kit === null) {
      const project = documentKits(await this.context.read(binding.project));
      target = project?.defaultKit === null || project === null ? undefined : await kits.find(project.defaultKit);
      if (target === undefined) return refusal("This project has no default kit. Name a kit, or ask the person to pick one in the Design system rail.");
    } else {
      target = await this.named(kits, args.kit);
      if (target === undefined) return refusal(`no kit ${String(args.kit)}`);
    }
    if (target.shipped) return refusal(`${target.name} is a shipped kit and read-only. Ask the person to duplicate it.`);
    const base = target.draft ?? target;
    const result = applyKitOps(asKit(base), ops);
    if (!result.ok) return { value: { error: `op ${result.op}: ${result.refusal}` }, isError: true };
    if (result.kit === null) return refusal("The kit cannot be removed by a write.");
    let saved: KitEntry;
    try {
      saved = await kits.setDraft(target.id, { name: result.kit.name, modes: result.kit.modes, tokens: result.kit.tokens, ...(result.kit.guidance === undefined ? {} : { guidance: result.kit.guidance }) });
    } catch (failure) {
      return refusal(failure instanceof Error && failure.message.trim() !== "" ? failure.message : "the draft could not be written");
    }
    this.context.activity(binding.project, binding.chatId, {
      id: `kit:${randomUUID()}`,
      tone: "tool",
      kind: "kit.written",
      summary: `Drafted changes to ${saved.name}`,
      payload: { kit: { id: saved.id, name: saved.name, tokens: result.kit.tokens.length, modes: result.kit.modes, draft: true } },
      turnId: turnId ?? null,
      createdAt: new Date().toISOString(),
    });
    return { value: { ok: true, draft: true, kit: saved.id, name: saved.name, tokens: result.kit.tokens.length, modes: result.kit.modes } };
  }

  async pageKit(binding: McpBinding, args: Record<string, unknown>): Promise<ToolAnswer> {
    const { context } = this;
    const kits = context.kits;
    if (kits === undefined) return refusal("Kits are not available in this build.");
    const turn = context.chatTurn(binding.project, binding.chatId);
    if (turn.interactionMode === "plan") return refusal(PLAN_NO_WRITES_MESSAGE);
    const shapeId = typeof args.shapeId === "string" ? roomShapeId(args.shapeId.trim()) : "";
    if (shapeId === "") return refusal("shapeId must name the page or motion");
    let id: string | null = null;
    if (args.kit !== null) {
      const kit = await this.named(kits, args.kit);
      if (kit === undefined) return refusal(`no kit ${String(args.kit)}`);
      id = kit.id;
    }
    const mode = typeof args.mode === "string" && args.mode !== "" ? args.mode : undefined;
    let prepared: Awaited<ReturnType<AgentKits["pageKitChange"]>>;
    let applied: Applied;
    try {
      prepared = await kits.pageKitChange(binding.project, shapeId, id, mode);
      applied = await context.apply(binding.project, prepared.change, { kind: "server", id: `chat:${binding.chatId}` });
    } catch (failure) {
      return refusal(failure instanceof Error && failure.message.trim() !== "" ? failure.message : "the kit could not be set");
    }
    if (turn.turnCount !== undefined) {
      (await context.turnChanges(binding.project)).record(binding.chatId, turn.turnCount, new Map([[shapeId, prepared.before]]), new Map([[shapeId, prepared.after]]), applied.clock);
    }
    return { value: { ok: true, kit: prepared.kit, file: prepared.file, clock: applied.clock } };
  }

  tools(): McpTool[] {
    if (this.context.kits !== undefined) {
      return [
        {
          name: "kit_read",
          description: KIT_READ_V2_DESCRIPTION,
          inputSchema: { type: "object", properties: { page: { type: "string", description: KIT_V2_ARGUMENTS.page } }, additionalProperties: false },
          call: (binding, args) => this.read(binding, args),
        },
        {
          name: "kit_write",
          description: KIT_WRITE_V2_DESCRIPTION,
          inputSchema: {
            type: "object",
            properties: { kit: { type: "string", description: KIT_V2_ARGUMENTS.kit }, ops: { type: "array", items: { type: "object" }, description: KIT_OPS_DESCRIPTION } },
            required: ["ops"],
          },
          call: (binding, args) => this.write(binding, args),
        },
      ];
    }
    return [
      {
        name: "kit_read",
        description: KIT_READ_DESCRIPTION,
        inputSchema: { type: "object", properties: {}, additionalProperties: false },
        call: (binding) => this.read(binding),
      },
      {
        name: "kit_write",
        description: KIT_WRITE_DESCRIPTION,
        inputSchema: { type: "object", properties: { ops: { type: "array", items: { type: "object" }, description: "The kit operations, in order. See kit_write's description for each op." } }, required: ["ops"] },
        call: (binding, args) => this.write(binding, args),
      },
    ];
  }

  pageKitTool(): McpTool {
    return {
      name: "page_kit",
      description: PAGE_KIT_DESCRIPTION,
      inputSchema: {
        type: "object",
        properties: {
          shapeId: { type: "string", description: KIT_V2_ARGUMENTS.shapeId },
          kit: { type: ["string", "null"], description: KIT_V2_ARGUMENTS.pageKit },
          mode: { type: "string", description: KIT_V2_ARGUMENTS.mode },
        },
        required: ["shapeId", "kit"],
      },
      call: (binding, args) => this.pageKit(binding, args),
    };
  }
}
