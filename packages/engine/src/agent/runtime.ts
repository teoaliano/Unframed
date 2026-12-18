import { randomUUID } from "node:crypto";
import { stat } from "node:fs/promises";
import type { DatabaseSync } from "node:sqlite";
import {
  answersWithFiles,
  buildPreamble,
  agentShapeId,
  editorTabFacts,
  elementContext,
  roomShapeId,
  changeNote,
  isProviderCommand,
  canSteer,
  chatSummary,
  DEFAULT_RUNTIME_MODE,
  classifyToolItem,
  failureSentence,
  openRequests,
  plainText,
  projectSlug,
  QUIT_MID_TURN,
  CODE_CHANGED,
  CODE_FILES_KEPT,
  checkpointRef,
  keptCheckpointRefs,
  SEARCH_LIMIT_MAX,
  searchChats,
  selectionLabel,
  shapeKind,
  type ActivityInput,
  type AgentProvider,
  type Chat,
  type ChatCommand,
  type ChatEvent,
  type ClientCommand,
  type InteractionMode,
  type MessageAttachment,
  type ModelSelection,
  type PreambleAttachment,
  type RejectionCode,
  type RuntimeEvent,
  type RuntimeEventDraft,
  type RuntimeMode,
  type SelectedShape,
  type SkippedBy,
  type ThreadSearchMatch,
  type TurnOutcome,
  type ChatProvider,
  agentMention,
  agentName,
  commentMentionMessage,
  commentText,
  commentThreads,
  PERSON_AUTHOR,
  type CommentAuthor,
  type CommentRecordLike,
} from "@unframed/domain";
import type { ArtifactDiffFile, CodeChange, ElementChip } from "@unframed/contracts";
import type { TLRecord } from "@tldraw/tlschema";
import { agentSystemPrompt, repositorySystemPrompt, SETUP_SYSTEM_PROMPT, WHITEBOARD_ONLY_TOOLS, type Features, type Kit } from "@unframed/domain";
import type { Applied, CanvasChange, ChangeLogRow, ChangeOrigin } from "../canvas/rooms.ts";
import { errorText, logError, logInfo } from "../log.ts";
import { activity as recordActivity } from "../activity.ts";
import type { AdapterContext, ProviderAdapter, TurnAttachment } from "./adapter.ts";
import { scriptedAdapter } from "./adapters/scripted.ts";
import { AttachmentStore } from "./attachmentStore.ts";
import { KitTools } from "../kits/kitTools.ts";
import { CanvasTools } from "./canvasTools.ts";
import { CommentTools } from "./commentTools.ts";
import { CommentChats } from "./commentChats.ts";
import { shapeBoxes } from "../runs/shapeBounds.ts";
import type { CommittedChange } from "../canvas/loggedStorage.ts";
import { latestTurnId, OutsideChats } from "./outsideChats.ts";
import { outsideSelectionTools } from "./selectionTools.ts";
import { outsideAgentTools, type OutsideToolDeps } from "./outsideTools.ts";
import { linkReadTool } from "./linkTool.ts";
import { AgentGeneration } from "./agentGeneration.ts";
import { generateArguments, generateTool } from "./generateTool.ts";
import { AgentNodeRuns, nodeRunArguments, nodeRunTool } from "./nodeRunTool.ts";
import type { ChainInput, PlannedStep } from "../nodes/nodeRuns.ts";
import type { ChainStarted } from "@unframed/contracts";
import type { ConnectionBook } from "../agentConnections/book.ts";
import type { GenerationProvider, ImagePricingAnswer, ImageRunRequest, ModelEntry, RunEvent, TextRunRequest, VideoStartRequest } from "@unframed/contracts";

interface GenerationRuns {
  readonly nodes: { readonly plan: (input: ChainInput) => Promise<{ readonly steps: ReadonlyArray<PlannedStep> }>; readonly run: (input: ChainInput) => Promise<ChainStarted> };
  readonly runImage: (request: ImageRunRequest) => Promise<{ runId: string; batchId: string; placeholders: string[] }>;
  readonly runText: (request: TextRunRequest) => Promise<{ runId: string; batchId: string; placeholders: string[] }>;
  readonly pricing: (model: string) => Promise<ImagePricingAnswer>;
  readonly models: (kind: "image" | "video", provider: GenerationProvider) => Promise<ReadonlyArray<ModelEntry>>;
  readonly defaultModel: (kind: "image" | "video", provider: GenerationProvider) => Promise<string>;
  readonly providerKeys: () => Promise<{ readonly hasKey: boolean; readonly hasVercelKey: boolean }>;
  readonly startVideo: (request: VideoStartRequest) => Promise<{ jobId: string; status: string; shapeId: string }>;
  readonly onVideoFinished: (jobId: string, handler: (outcome: { ok: boolean; cost: number | null }) => void) => () => void;
  readonly track: (project: string, handler: (event: RunEvent) => void) => () => void;
  readonly book: ConnectionBook;
}
import type { LiveSelection } from "../selection/liveSelection.ts";
import { OUTSIDE_TURN_IDLE_MS } from "@unframed/domain";
import { ChatEngine, CommandRejected } from "./chatEngine.ts";
import type { RunEnvironment } from "./detection.ts";
import { McpTokens, McpToolRegistry, MCP_PATH, type McpBinding, type McpTool, type ToolAnswer } from "./mcp.ts";
import type { AgentToolContext } from "../artifacts/artifactTools.ts";
import { ProviderService, SESSION_IDLE_MS, type SessionShape } from "./providerService.ts";
import { writeTurnSidecar } from "./sidecar.ts";
import { planRevert, TurnChanges } from "./turnChanges.ts";
import { planKitRevert } from "../kits/kitTurn.ts";
import { kitOf } from "../kits/tokensFile.ts";
import { artifactDiff } from "./turnDiff.ts";

interface AgentRuntimeDeps {
  readonly dataDir: string;
  readonly selection: LiveSelection;
  readonly generationRuns: GenerationRuns;
  readonly outsideTurnIdleMs?: number;
  readonly testAgentScript: string | undefined;
  readonly idleMs: number | undefined;
  readonly uploadUrlTtlMs: number | undefined;
  readonly agentDebug: boolean;
  readonly projectFolder: (project: string) => Promise<string | undefined>;
  readonly openDatabase: (slug: string) => Promise<DatabaseSync>;
  readonly registerCloser: (slug: string, name: string, close: () => Promise<void>) => Promise<() => void>;
  readonly rooms: {
    readonly read: (project: string) => Promise<ReadonlyArray<TLRecord>>;
    readonly apply: (project: string, change: CanvasChange, origin: ChangeOrigin) => Promise<Applied>;
    readonly clock: (project: string) => Promise<number>;
    readonly changeLog: (project: string, clock: number) => Promise<ReadonlyArray<ChangeLogRow>>;
  };
  readonly runEnvironment: (provider: AgentProvider) => Promise<RunEnvironment>;
  readonly defaultModel: (provider: AgentProvider) => Promise<string | undefined>;
  readonly providerCommands?: (provider: AgentProvider) => Promise<ReadonlyArray<string> | undefined>;
  readonly saveMedia: OutsideToolDeps["save"];
  readonly realAdapter: (provider: AgentProvider, context: AdapterContext) => ProviderAdapter;
  readonly extraTools?: (context: AgentToolContext) => ReadonlyArray<McpTool>;
  readonly onSessionClosed?: (project: string, chatId: string) => void;
  readonly providerReady?: (provider: AgentProvider) => Promise<boolean>;
  readonly features: Features;
  readonly repository?: (project: string) => Promise<AgentRepository | undefined>;
}

export interface AgentRepository {
  readonly root: string;
  readonly setupFiles: ReadonlyArray<string>;
  readonly worktrees: string;
  readonly setupChat: string | null;
  readonly worktreeOf: (instance: string) => Promise<string | undefined>;
  readonly checkpoint: (instance: string, chatId: string, turn: number) => Promise<void>;
  readonly checkpointChanges: (instance: string, chatId: string, turn: number) => Promise<ReadonlyArray<CodeChange>>;
  readonly sweepCheckpoints: (keep: (ref: string) => boolean) => Promise<void>;
}

const offeredIn = (repository: AgentRepository | undefined, chatId: string) => (tool: McpTool): boolean => {
  if (tool.scope === "repository") return repository !== undefined;
  if (tool.scope === "setup") return repository !== undefined && repository.setupChat === chatId;
  return repository === undefined || !WHITEBOARD_ONLY_TOOLS.has(tool.name);
};

const runKey = (chatId: string, turn: number): string => `${chatId}:${turn}`;

export class DispatchError extends Error {
  readonly code: RejectionCode;
  constructor(code: RejectionCode, message: string) {
    super(message);
    this.code = code;
  }
}

interface ActiveTurn {
  readonly turnId: string;
  readonly turnCount: number;
  readonly interactionMode: InteractionMode;
  readonly startedAt: number;
  readonly model: string;
  readonly command: boolean;
}

class ProjectAgent {
  readonly slug: string;
  readonly folder: string;
  readonly engine: ChatEngine;
  readonly turnChanges: TurnChanges;
  readonly commentChats: CommentChats;
  ingestion: Promise<unknown> = Promise.resolve();
  readonly subscriptions = new Set<() => void>();
  closed = false;

  constructor(slug: string, folder: string, db: DatabaseSync) {
    this.slug = slug;
    this.folder = folder;
    this.engine = new ChatEngine(slug, db);
    this.turnChanges = new TurnChanges(db);
    this.commentChats = new CommentChats(db);
  }
}

const serverCommandId = () => `server:${randomUUID()}`;

type Bare<C> = C extends unknown ? Omit<C, "commandId" | "projectId" | "threadId"> : never;

const record = (value: unknown): Record<string, any> => (typeof value === "object" && value !== null ? (value as Record<string, any>) : {});

const withKit = (records: ReadonlyArray<TLRecord>, kit: Kit | null): TLRecord => {
  const document = records.find((record) => record.typeName === "document") ?? { id: "document:document", typeName: "document", gridSize: 10, name: "", meta: {} };
  const meta = { ...(document as { meta: Record<string, unknown> }).meta };
  const unframed = { ...((meta.unframed as Record<string, unknown> | undefined) ?? {}) };
  if (kit === null) delete unframed.kit;
  else unframed.kit = kit;
  return { ...document, meta: { ...meta, unframed } } as unknown as TLRecord;
};

export class AgentRuntime {
  readonly tokens = new McpTokens();
  readonly registry = new McpToolRegistry();
  readonly outside: OutsideChats;
  readonly outsideTools: McpTool[];
  private readonly generation: AgentGeneration;
  private readonly nodeRuns: AgentNodeRuns;
  readonly attachments: AttachmentStore;
  readonly providers: ProviderService;
  private readonly projects = new Map<string, Promise<ProjectAgent>>();
  private readonly chatProjects = new Map<string, string>();
  private readonly activeTurns = new Map<string, ActiveTurn>();
  private readonly checkpointed = new Map<string, { readonly turnId: string; readonly turnCount: number; readonly instance: string }>();
  private readonly heldMentions = new Map<string, Array<{ readonly project: string; readonly threadId: string; readonly provider: AgentProvider }>>();
  private readonly paidRuns = new Map<string, number>();
  private readonly adapters = new Map<AgentProvider, ProviderAdapter>();
  private readonly settledAgents = new Map<string, ProjectAgent>();
  private apiPort = 0;
  private readonly deps: AgentRuntimeDeps;

  constructor(deps: AgentRuntimeDeps) {
    this.deps = deps;
    this.attachments = new AttachmentStore(deps.dataDir, deps.uploadUrlTtlMs);
    const context: AgentToolContext = {
      read: (project) => deps.rooms.read(project),
      apply: (project, change, origin) => deps.rooms.apply(project, change, origin),
      folder: async (project) => (await this.project(project)).folder,
      turnChanges: async (project) => (await this.project(project)).turnChanges,
      chatTurn: (project, chatId) => this.chatTurn(project, chatId),
      isOutside: (project, chatId) => this.settledAgents.get(projectSlug(project))?.engine.chat(chatId)?.outside !== undefined,
      liveSelection: (project) => deps.selection.current(projectSlug(project)),
      tag: (project, chatId, ids) => void this.tag(project, chatId, ids),
      activity: (project, chatId, activity) =>
        void this.project(project).then(
          (agent) => this.activity(agent, chatId, activity),
          () => undefined,
        ),
    };
    for (const tool of new CanvasTools(context, deps.features).tools()) this.registry.register(tool);
    for (const tool of new CommentTools({ ...context, author: (project, chatId) => this.commentAuthor(project, chatId) }).tools()) this.registry.register(tool);
    for (const tool of new KitTools(context).tools()) this.registry.register(tool);
    this.generation = new AgentGeneration({
      records: (project) => deps.rooms.read(project),
      recordsOf: async (project, ids) => {
        const byId = new Map((await deps.rooms.read(project)).map((record) => [record.id as string, record]));
        return new Map(ids.map((id) => [id, byId.get(id)]));
      },
      runImage: (request) => deps.generationRuns.runImage(request),
      runText: (request) => deps.generationRuns.runText(request),
      pricing: (model) => deps.generationRuns.pricing(model),
      models: (kind, provider) => deps.generationRuns.models(kind, provider),
      defaultModel: (kind, provider) => deps.generationRuns.defaultModel(kind, provider),
      providerKeys: () => deps.generationRuns.providerKeys(),
      startVideo: (request) => deps.generationRuns.startVideo(request),
      onVideoFinished: (jobId, handler) => deps.generationRuns.onVideoFinished(jobId, handler),
      track: (project, handler) => deps.generationRuns.track(project, handler),
      book: deps.generationRuns.book,
      recordTurn: async (project, chatId, turn, before, after) => {
        const agent = await this.project(project);
        agent.turnChanges.record(chatId, turn, before, after, await deps.rooms.clock(project));
      },
      holds: {
        runStarted: (chatId, turn) => {
          this.paidRuns.set(runKey(chatId, turn), (this.paidRuns.get(runKey(chatId, turn)) ?? 0) + 1);
          this.outside.runStarted(chatId);
        },
        runEnded: (chatId, turn) => {
          const remaining = (this.paidRuns.get(runKey(chatId, turn)) ?? 1) - 1;
          if (remaining > 0) this.paidRuns.set(runKey(chatId, turn), remaining);
          else this.paidRuns.delete(runKey(chatId, turn));
          this.outside.runEnded(chatId);
        },
      },
      activity: async (project, chatId, draft) => {
        const agent = await this.project(project);
        await this.activity(agent, chatId, {
          id: `${draft.kind}:${randomUUID()}`,
          tone: "info",
          kind: draft.kind,
          summary: draft.summary,
          payload: draft.payload,
          turnId: draft.turnId,
          createdAt: new Date().toISOString(),
        });
      },
    });
    this.outsideTools = [
      ...outsideSelectionTools({ hub: deps.selection, read: (project) => deps.rooms.read(project) }),
      ...outsideAgentTools({ note: (binding, text) => this.outsideNote(binding, text), save: (project, input) => deps.saveMedia(project, input) }),
      linkReadTool(() => [...this.registry.list(), ...this.outsideTools]),
    ];
    this.outside = new OutsideChats(
      {
        agent: (slug) => this.project(slug),
        command: (agent, chatId, command) => this.internal(agent as ProjectAgent, chatId, command).then(() => undefined),
        activity: (agent, chatId, activity) => this.activity(agent as ProjectAgent, chatId, activity).then(() => undefined),
        clock: (slug) => deps.rooms.clock(slug).catch(() => null),
        changeLog: (slug, since) => deps.rooms.changeLog(slug, since),
      },
      deps.outsideTurnIdleMs ?? OUTSIDE_TURN_IDLE_MS,
    );
    for (const tool of deps.extraTools?.(context) ?? []) this.registry.register(tool);
    this.registry.register(generateTool((binding, args) => this.generateFor(binding, args)));
    this.nodeRuns = new AgentNodeRuns({
      plan: (input) => deps.generationRuns.nodes.plan(input),
      run: (input) => deps.generationRuns.nodes.run(input),
      recordsOf: async (project, ids) => {
        const byId = new Map((await deps.rooms.read(project)).map((record) => [record.id as string, record]));
        return new Map(ids.map((id) => [id, byId.get(id)]));
      },
      recordTurn: async (project, chatId, turn, before, after) => {
        const agent = await this.project(project);
        agent.turnChanges.record(chatId, turn, before, after, await deps.rooms.clock(project));
      },
      holds: {
        runStarted: (chatId, turn) => {
          this.paidRuns.set(runKey(chatId, turn), (this.paidRuns.get(runKey(chatId, turn)) ?? 0) + 1);
          this.outside.runStarted(chatId);
        },
        runEnded: (chatId, turn) => {
          const remaining = (this.paidRuns.get(runKey(chatId, turn)) ?? 1) - 1;
          if (remaining > 0) this.paidRuns.set(runKey(chatId, turn), remaining);
          else this.paidRuns.delete(runKey(chatId, turn));
          this.outside.runEnded(chatId);
        },
      },
      activity: async (project, chatId, draft) => {
        const agent = await this.project(project);
        await this.activity(agent, chatId, { id: `${draft.kind}:${randomUUID()}`, tone: "info", kind: draft.kind, summary: draft.summary, payload: draft.payload, turnId: draft.turnId, createdAt: new Date().toISOString() });
      },
      book: deps.generationRuns.book,
    });
    if (deps.features.has("nodes")) this.registry.register(nodeRunTool((binding, args) => this.nodeRunFor(binding, args)));
    this.registry.setFilter(async (binding) => offeredIn(await this.repositoryOf(binding.project), binding.chatId));
    this.providers = new ProviderService({
      adapterFor: (provider) => this.adapterFor(provider),
      tokens: this.tokens,
      mcpUrl: () => `http://127.0.0.1:${this.apiPort}${MCP_PATH}`,
      idleMs: deps.idleMs ?? SESSION_IDLE_MS,
      attachmentsDir: this.attachments.folder,
      runEnvironment: deps.runEnvironment,
      onIdleClose: (project, chatId) => void this.idleClosed(project, chatId),
      ...(deps.onSessionClosed === undefined ? {} : { onClosed: deps.onSessionClosed }),
    });
  }

  private repositoryOf(project: string): Promise<AgentRepository | undefined> {
    return this.deps.repository?.(projectSlug(project)).catch(() => undefined) ?? Promise.resolve(undefined);
  }

  private async sessionShape(agent: ProjectAgent, chat: Chat): Promise<{ readonly projectDir: string; readonly shape: SessionShape; readonly working?: { readonly instance: string; readonly repository: AgentRepository } }> {
    const repository = await this.repositoryOf(agent.slug);
    const tools = this.registry.list().filter(offeredIn(repository, chat.id)).map((tool) => tool.name);
    if (repository === undefined) return { projectDir: agent.folder, shape: { tools } };
    const working = await this.workingInstance(agent, chat, repository);
    const withRepository = repositorySystemPrompt(agentSystemPrompt(this.deps.features), { root: repository.root, worktrees: repository.worktrees, setupFiles: repository.setupFiles });
    const systemPrompt = repository.setupChat === chat.id ? `${withRepository}\n\n${SETUP_SYSTEM_PROMPT}` : withRepository;
    return {
      projectDir: working?.worktree ?? agent.folder,
      shape: { tools, systemPrompt, grantedDirectories: [repository.worktrees] },
      ...(working === undefined ? {} : { working: { instance: working.instance, repository } }),
    };
  }

  private async workingScreens(agent: ProjectAgent, chat: Chat): Promise<Array<{ readonly id: string; readonly instance: string }>> {
    const byId = new Map((await this.deps.rooms.read(agent.slug)).map((item) => [item.id as string, item]));
    return chat.tags.flatMap((id) => {
      const shape = byId.get(id) as { typeName?: string; type?: string; props?: { instance?: unknown } } | undefined;
      return shape?.typeName === "shape" && shape.type === "screen" && typeof shape.props?.instance === "string" ? [{ id, instance: shape.props.instance }] : [];
    });
  }

  private async workingInstance(agent: ProjectAgent, chat: Chat, repository: AgentRepository): Promise<{ readonly instance: string; readonly worktree: string } | undefined> {
    for (const screen of await this.workingScreens(agent, chat)) {
      const worktree = await repository.worktreeOf(screen.instance);
      if (worktree !== undefined) return { instance: screen.instance, worktree };
    }
    return undefined;
  }

  private async checkpointTurn(chatId: string, turn: { readonly turnId: string; readonly turnCount: number }, working: { readonly instance: string; readonly repository: AgentRepository }): Promise<void> {
    const pending = { turnId: turn.turnId, turnCount: turn.turnCount, instance: working.instance };
    this.checkpointed.set(chatId, pending);
    try {
      await working.repository.checkpoint(working.instance, chatId, turn.turnCount);
    } catch (error) {
      if (this.checkpointed.get(chatId) === pending) this.checkpointed.delete(chatId);
      logError(`chat ${chatId}: could not checkpoint Instance ${working.instance}: ${errorText(error)}`);
    }
  }

  private async noteCodeChanges(agent: ProjectAgent, chatId: string, turn: { readonly turnId: string; readonly turnCount: number }): Promise<void> {
    const checkpoint = this.checkpointed.get(chatId);
    if (checkpoint === undefined || checkpoint.turnId !== turn.turnId) return;
    try {
      const repository = await this.repositoryOf(agent.slug);
      if (repository === undefined) return;
      const files = await repository.checkpointChanges(checkpoint.instance, chatId, turn.turnCount);
      if (files.length === 0) return;
      const summary = `Changed ${files.length} ${files.length === 1 ? "file" : "files"} of the code`;
      await this.activity(agent, chatId, {
        id: `${CODE_CHANGED}:${turn.turnId}`,
        tone: "info",
        kind: CODE_CHANGED,
        summary,
        payload: { instance: checkpoint.instance, turnCount: turn.turnCount, files: files.slice(0, CODE_FILES_KEPT), count: files.length },
        turnId: turn.turnId,
        createdAt: new Date().toISOString(),
      });
    } catch (error) {
      logError(`chat ${chatId}: could not read the code changes of turn ${turn.turnCount}: ${errorText(error)}`);
    } finally {
      if (this.checkpointed.get(chatId) === checkpoint) this.checkpointed.delete(chatId);
    }
  }

  private async sweepCheckpoints(agent: ProjectAgent): Promise<void> {
    const repository = await this.repositoryOf(agent.slug);
    if (repository === undefined) return;
    const inFlight = (ref: string) =>
      [...this.checkpointed].some(([chatId, checkpoint]) => agent.engine.chat(chatId)?.deletedAt === null && checkpointRef(checkpoint.instance, chatId, checkpoint.turnCount) === ref);
    const kept = () => new Set(keptCheckpointRefs(Object.values(agent.engine.model.chats)));
    const first = kept();
    await repository.sweepCheckpoints((ref) => first.has(ref) || inFlight(ref) || kept().has(ref)).catch((error: unknown) => logError(`${agent.slug}: could not prune checkpoints: ${errorText(error)}`));
  }

  async setupScreen(project: string, chatId: string): Promise<string | undefined> {
    const agent = await this.project(project);
    const chat = agent.engine.chat(chatId);
    return chat === undefined ? undefined : (await this.workingScreens(agent, chat))[0]?.id;
  }

  turnIdOf(project: string, chatId: string): string | null {
    return this.chatTurn(project, chatId).turnId ?? null;
  }

  appendActivity(project: string, chatId: string, activity: ActivityInput): void {
    void this.project(project).then(
      (agent) => this.activity(agent, chatId, activity),
      () => undefined,
    );
  }

  commentCommitted(project: string, change: CommittedChange): void {
    if (change.origin.kind !== "session") return;
    for (const id of change.created) {
      if (!id.startsWith("comment:")) continue;
      const comment = change.records.get(id) as unknown as CommentRecordLike | undefined;
      if (comment === undefined || comment.authorId !== PERSON_AUTHOR || comment.isDeleted === true) continue;
      const provider = agentMention(commentText(comment.body));
      if (provider === null) continue;
      void this.startCommentTurn(project, String(comment.threadId), provider).catch((error: unknown) => logError(`comment mention in ${project}: ${errorText(error)}`));
    }
  }

  private async startCommentTurn(project: string, threadId: string, provider: AgentProvider): Promise<void> {
    if (this.deps.testAgentScript === undefined && this.deps.providerReady !== undefined && !(await this.deps.providerReady(provider).catch(() => false))) return;
    const agent = await this.project(project);
    const records = await this.deps.rooms.read(agent.slug);
    const thread = commentThreads(records as unknown as CommentRecordLike[]).find((candidate) => candidate.id === threadId);
    if (thread === undefined) return;
    const boxes = shapeBoxes(records);
    const text = commentMentionMessage(thread, (shapeId) => boxes.get(shapeId)?.page);
    const now = () => new Date().toISOString();
    let chatId = agent.commentChats.get(threadId, provider);
    if (chatId === undefined || agent.engine.chat(chatId)?.deletedAt !== null) {
      chatId = randomUUID();
      await this.dispatch({ type: "thread.create", commandId: randomUUID(), projectId: agent.slug, threadId: chatId, modelSelection: { provider, model: "", traits: {} }, createdAt: now() });
      await this.dispatch({ type: "thread.meta.update", commandId: randomUUID(), projectId: agent.slug, threadId: chatId, title: `Comment #${thread.number}` });
      agent.commentChats.set(threadId, provider, chatId);
    }
    const current = agent.engine.chat(chatId);
    const running = current?.latestTurn?.state === "running";
    if (running && !canSteer(current!, text)) {
      this.heldMentions.set(chatId, [...(this.heldMentions.get(chatId) ?? []), { project, threadId, provider }]);
      return;
    }
    await this.dispatch({
      type: "thread.turn.start",
      commandId: randomUUID(),
      projectId: agent.slug,
      threadId: chatId,
      message: { messageId: `comment:${randomUUID()}`, text, attachments: [] },
      ...(running ? { steer: true } : {}),
      createdAt: now(),
    });
  }

  private commentAuthor(project: string, chatId: string): CommentAuthor {
    const chat = this.settledAgents.get(projectSlug(project))?.engine.chat(chatId);
    if (chat?.outside !== undefined) {
      const connection = this.deps.generationRuns.book.list().find((entry) => entry.id === chat.outside!.connectionId);
      return { kind: "agent", chatId, provider: "outside", name: agentName("outside", connection?.name) };
    }
    const provider = chat?.modelSelection.provider === "codex" ? "codex" : "claude";
    return { kind: "agent", chatId, provider, name: agentName(provider) };
  }

  private async outsideNote(binding: McpBinding, text: string): Promise<void> {
    const agent = await this.project(binding.project);
    const turnId = latestTurnId(agent.engine, binding.chatId);
    const messageId = `assistant:note:${randomUUID()}`;
    await this.internal(agent, binding.chatId, { type: "thread.message.assistant.delta", messageId, turnId, delta: text });
    await this.internal(agent, binding.chatId, { type: "thread.message.assistant.complete", messageId, turnId });
  }

  setApiPort(port: number): void {
    this.apiPort = port;
  }

  private adapterContext(): AdapterContext {
    return {
      emit: (chatId, draft) => this.onRuntimeEvent(chatId, draft),
      runtimeMode: (chatId) => this.runtimeModeOf(chatId),
      registeredTools: () => this.registry.names(),
      generationDetail: (chatId, input, tool) => this.generationDetail(chatId, input, tool),
      log: (chatId, line) => {
        if (this.deps.agentDebug) logInfo(`[agent ${chatId}] ${line}`);
      },
      dataDir: this.deps.dataDir,
      systemPrompt: agentSystemPrompt(this.deps.features),
    };
  }

  private eventProvider(provider: ChatProvider | undefined): ProviderAdapter["provider"] {
    return this.adapterFor(provider === undefined || provider === "outside" ? "claude" : provider).provider;
  }

  private adapterFor(provider: AgentProvider): ProviderAdapter {
    const key: AgentProvider = this.deps.testAgentScript !== undefined ? "claude" : provider;
    let adapter = this.adapters.get(key);
    if (!adapter) {
      adapter =
        this.deps.testAgentScript !== undefined
          ? scriptedAdapter(this.deps.testAgentScript, this.adapterContext())
          : this.deps.realAdapter(provider, this.adapterContext());
      this.adapters.set(key, adapter);
    }
    return adapter;
  }

  private runtimeModeOf(chatId: string): RuntimeMode {
    const project = this.chatProjects.get(chatId);
    const agent = project === undefined ? undefined : this.settledAgents.get(project);
    return agent?.engine.chat(chatId)?.runtimeMode ?? DEFAULT_RUNTIME_MODE;
  }

  liveActivity(name: string): { readonly running: number; readonly needsYou: number } {
    const agent = this.settledAgents.get(projectSlug(name));
    if (agent === undefined) return { running: 0, needsYou: 0 };
    let running = 0;
    let needsYou = 0;
    for (const chat of Object.values(agent.engine.model.chats)) {
      if (chat.deletedAt !== null) continue;
      const summary = chatSummary(chat);
      if (summary.status === "running") running++;
      if (summary.hasPendingApproval || summary.hasPendingUserInput || summary.hasActionableProposedPlan) needsYou++;
    }
    return { running, needsYou };
  }

  project(name: string): Promise<ProjectAgent> {
    const slug = projectSlug(name);
    const known = this.projects.get(slug);
    if (known) return known;
    const opening = (async () => {
      const folder = await this.deps.projectFolder(slug);
      const exists = folder !== undefined && (await stat(folder).then((info) => info.isDirectory(), () => false));
      if (!exists || folder === undefined) throw new DispatchError("not_found", `There is no project named "${slug}".`);
      const db = await this.deps.openDatabase(slug);
      const agent = new ProjectAgent(slug, folder, db);
      for (const chat of Object.values(agent.engine.model.chats)) this.chatProjects.set(chat.id, slug);
      agent.engine.onCommit((events) => this.react(agent, events));
      await this.deps.registerCloser(slug, "chat store", () => this.closeProject(agent));
      this.settledAgents.set(slug, agent);
      await this.reconcile(agent);
      void this.sweepCheckpoints(agent);
      return agent;
    })();
    this.projects.set(slug, opening);
    opening.catch(() => {
      if (this.projects.get(slug) === opening) this.projects.delete(slug);
    });
    return opening;
  }

  private async closeProject(agent: ProjectAgent): Promise<void> {
    await this.outside.settleOpen(agent).catch((error: unknown) => logError(`outside turns of ${agent.slug}: ${errorText(error)}`));
    agent.closed = true;
    if (this.settledAgents.get(agent.slug) === agent) {
      this.settledAgents.delete(agent.slug);
      this.projects.delete(agent.slug);
    }
    for (const stop of [...agent.subscriptions]) stop();
    await this.providers.stopProject(agent.slug);
    await agent.engine.settled().catch(() => undefined);
    agent.engine.close();
  }

  private async reconcile(agent: ProjectAgent): Promise<void> {
    for (const chat of Object.values(agent.engine.model.chats)) {
      if (chat.deletedAt !== null) continue;
      const running = chat.latestTurn?.state === "running" || chat.session?.status === "starting" || chat.session?.status === "running";
      if (!running || this.providers.has(chat.id)) continue;
      if (chat.outside !== undefined) {
        await this.outside.settle(agent, chat.id);
        if (agent.engine.chat(chat.id)?.session?.status === "running") {
          await this.internal(agent, chat.id, { type: "thread.session.set", session: { status: "ready", activeTurnId: null, lastError: null } });
        }
        continue;
      }
      await this.clearRequests(agent, chat);
      if (chat.latestTurn?.state === "running") {
        await this.settle(agent, chat.id, { state: "failed", errorMessage: QUIT_MID_TURN });
      } else {
        await this.internal(agent, chat.id, { type: "thread.session.set", session: { status: "error", activeTurnId: null, lastError: QUIT_MID_TURN } });
      }
    }
  }

  private async clearRequests(agent: ProjectAgent, chat: Chat): Promise<void> {
    const now = new Date().toISOString();
    for (const request of openRequests(chat, "approval")) {
      await this.activity(agent, chat.id, {
        id: `cleared:${randomUUID()}`,
        tone: "approval",
        kind: "approval.resolved",
        summary: "Approval resolved",
        payload: { requestId: record(request.payload).requestId, decision: "cancel" },
        turnId: request.turnId,
        createdAt: now,
      });
    }
    for (const question of openRequests(chat, "user-input")) {
      await this.activity(agent, chat.id, {
        id: `cleared:${randomUUID()}`,
        tone: "info",
        kind: "user-input.resolved",
        summary: "Question cancelled",
        payload: { requestId: record(question.payload).requestId, answers: {}, cancelled: true },
        turnId: question.turnId,
        createdAt: now,
      });
    }
  }

  endOutsideSession(sessionId: string): Promise<void> {
    return this.outside.endSession(sessionId, [...this.settledAgents.values()]);
  }

  disconnectOutside(connectionId: string): Promise<void> {
    return this.outside.disconnect(connectionId, [...this.settledAgents.values()]);
  }

  async dispatch(command: ClientCommand): Promise<{ sequence: number }> {
    const agent = await this.project(command.projectId);
    if (command.type === "thread.turn.revert" && agent.engine.chat(command.threadId)?.outside === undefined && (this.paidRuns.get(runKey(command.threadId, command.turnCount)) ?? 0) > 0) {
      throw new DispatchError("conflict", "Wait for the generation to land before reverting.");
    }
    if (command.type === "thread.turn.revert" && agent.engine.chat(command.threadId)?.outside !== undefined) {
      await this.outside.settle(agent, command.threadId);
    }
    let resolved: ChatCommand = command;
    if (command.type === "thread.turn.start") {
      const attachments: Array<MessageAttachment | { id: string; name: string }> = [];
      for (const ref of command.message.attachments) {
        const stored = await this.attachments.resolve(ref);
        attachments.push(stored ?? { id: ref.id, name: ref.name });
      }
      resolved = { ...command, message: { ...command.message, attachments } };
    } else if (command.type === "thread.user-input.respond" && command.attachmentsByQuestionId !== undefined) {
      const byQuestion: Record<string, Array<MessageAttachment | { id: string; name: string }>> = {};
      for (const [question, refs] of Object.entries(command.attachmentsByQuestionId)) {
        byQuestion[question] = [];
        for (const ref of refs) byQuestion[question].push((await this.attachments.resolve(ref)) ?? { id: ref.id, name: ref.name });
      }
      resolved = { ...command, attachmentsByQuestionId: byQuestion };
    } else if (command.type === "thread.create" && command.tags !== undefined) {
      resolved = { ...command, tags: await this.artifactsAmong(agent.slug, command.tags) };
    } else if (command.type === "thread.tags.add") {
      const ids = await this.artifactsAmong(agent.slug, command.ids);
      if (ids.length === 0) throw new DispatchError("not_found", "That artifact is no longer on the canvas.");
      resolved = { ...command, ids };
    }
    try {
      const answer = await agent.engine.dispatch(resolved, { actor: "client" });
      if (command.type === "thread.create") this.chatProjects.set(command.threadId, agent.slug);
      return answer;
    } catch (error) {
      if (error instanceof CommandRejected) throw new DispatchError(error.code, error.message);
      throw error;
    }
  }

  private async internal(agent: ProjectAgent, chatId: string, command: Bare<ChatCommand>): Promise<boolean> {
    if (agent.closed) return false;
    try {
      await agent.engine.dispatch({ ...command, commandId: serverCommandId(), projectId: agent.slug, threadId: chatId } as ChatCommand, { actor: "server" });
      return true;
    } catch (error) {
      if (!(error instanceof CommandRejected)) logError(`chat ${chatId}: ${command.type} failed: ${errorText(error)}`);
      return false;
    }
  }

  private activity(agent: ProjectAgent, chatId: string, activity: ActivityInput) {
    return this.internal(agent, chatId, { type: "thread.activity.append", activity });
  }

  private async artifactsAmong(project: string, ids: ReadonlyArray<string>): Promise<string[]> {
    const records = await this.deps.rooms.read(project);
    const artifacts = new Set(records.filter((item) => item.typeName === "shape" && (item.type === "page" || item.type === "motion" || item.type === "screen")).map((item) => item.id as string));
    return ids.filter((id) => artifacts.has(id));
  }

  private async tag(project: string, chatId: string, ids: ReadonlyArray<string>): Promise<void> {
    const agent = await this.project(project);
    const chat = agent.engine.chat(chatId);
    const fresh = ids.filter((id) => !chat?.tags.includes(id));
    if (fresh.length > 0) await this.internal(agent, chatId, { type: "thread.tags.add", ids: fresh });
  }

  private async generateFor(binding: McpBinding, args: Record<string, unknown>): Promise<ToolAnswer> {
    const checked = generateArguments(args);
    if (!checked.ok) return { value: { error: checked.message }, isError: true };
    const turn = this.chatTurn(binding.project, binding.chatId).turnCount;
    if (turn === undefined) return { value: { error: "Unframed could not open a turn for this call. Try again." }, isError: true };
    const turnId = this.chatTurn(binding.project, binding.chatId).turnId ?? null;
    return this.generation.generate({ project: binding.project, chatId: binding.chatId, turn, turnId, connectionId: binding.connectionId, ...checked });
  }

  private async nodeRunFor(binding: McpBinding, args: Record<string, unknown>): Promise<ToolAnswer> {
    const checked = nodeRunArguments(args);
    if (!checked.ok) return { value: { error: checked.message }, isError: true };
    const turn = this.chatTurn(binding.project, binding.chatId).turnCount;
    if (turn === undefined) return { value: { error: "Unframed could not open a turn for this call. Try again." }, isError: true };
    const turnId = this.chatTurn(binding.project, binding.chatId).turnId ?? null;
    return this.nodeRuns.run({ project: binding.project, chatId: binding.chatId, turn, turnId, connectionId: binding.connectionId, ids: checked.ids, downstream: checked.downstream, dryRun: checked.dryRun });
  }

  private async nodeRunDetail(chatId: string, input: Readonly<Record<string, unknown>>): Promise<string | undefined> {
    const project = this.chatProjects.get(chatId);
    return project === undefined ? undefined : this.nodeRuns.detail(project, { ...input });
  }

  private async generationDetail(chatId: string, input: Readonly<Record<string, unknown>>, tool = "generate"): Promise<string | undefined> {
    if (tool === "node_run") return this.nodeRunDetail(chatId, input);
    const project = this.chatProjects.get(chatId);
    const checked = generateArguments(input);
    if (project === undefined || !checked.ok) return undefined;
    const answer = await this.generation.generate({ project, chatId, turn: 0, turnId: null, ...checked, dryRun: true });
    const value = answer.value as { dryRun?: boolean; estimate?: string | null };
    if (answer.isError || value.dryRun !== true) return undefined;
    const what = checked.medium === "video" ? "a video" : checked.medium === "text" ? "a text answer" : checked.runs === 1 ? "an image" : `${checked.runs} images`;
    const shapes = checked.sources.length === 1 ? "1 shape" : `${checked.sources.length} shapes`;
    return `Generate ${what} from ${shapes}, ${value.estimate ?? "with no exact estimate"}.`;
  }

  private chatTurn(project: string, chatId: string) {
    const chat = this.settledAgents.get(projectSlug(project))?.engine.chat(chatId);
    const active = this.activeTurns.get(chatId);
    const latestUser = [...(chat?.messages ?? [])].reverse().find((message) => message.role === "user");
    return {
      turnCount: chat?.latestTurn?.state === "running" ? chat.latestTurn.turnCount : active?.turnCount,
      turnId: chat?.latestTurn?.state === "running" ? chat.latestTurn.turnId : active?.turnId,
      interactionMode: active?.interactionMode ?? chat?.interactionMode ?? "default",
      selection: latestUser?.context?.selection ?? [],
    };
  }

  private react(agent: ProjectAgent, events: ReadonlyArray<ChatEvent>): void {
    for (const event of events) {
      const p = record(event.payload);
      const chatId = event.aggregateId;
      switch (event.type) {
        case "thread.created":
          this.chatProjects.set(chatId, agent.slug);
          recordActivity("chat.create", { project: agent.slug, chat: chatId, provider: record(p.modelSelection).provider });
          break;
        case "thread.turn-start-requested":
          recordActivity("chat.turn.start", { project: agent.slug, chat: chatId, ...(p.steer === true ? { steer: true } : {}) });
          void this.providers.serial(chatId, () => this.startTurn(agent, chatId, p));
          break;
        case "thread.turn-interrupt-requested":
          void this.providers.serial(chatId, () => this.interrupt(agent, chatId));
          break;
        case "thread.approval-response-requested":
          void this.providers.respond(chatId, String(p.requestId), p.decision);
          break;
        case "thread.user-input-response-requested":
          void this.providers.answer(chatId, String(p.requestId), answersWithFiles(record(p.answers), this.answerFiles(record(p.attachmentsByQuestionId))));
          break;
        case "thread.runtime-mode-set":
          void this.providers.setRuntimeMode(chatId, p.runtimeMode);
          break;
        case "thread.session-stop-requested":
          void this.providers.serial(chatId, async () => {
            await this.providers.stop(chatId, "stopped");
            await this.internal(agent, chatId, { type: "thread.session.set", session: { status: "stopped", activeTurnId: null, lastError: null } });
          });
          break;
        case "thread.deleted":
          void this.providers.serial(chatId, () => this.providers.stop(chatId, "deleted")).then(() => this.sweepCheckpoints(agent));
          break;
        case "thread.turn-revert-requested":
          void this.providers.serial(chatId, () => this.revertTurn(agent, chatId, Number(p.turnCount)));
          break;
        case "thread.checkpoint-revert-requested":
          void this.providers.serial(chatId, () =>
            this.revertToCheckpoint(agent, chatId, {
              keep: Number(p.turnCount),
              restoreCanvas: p.restoreCanvas === true,
              dropped: Number(p.dropped ?? 0),
              revertTurns: Array.isArray(p.revertTurns) ? p.revertTurns.map(Number) : [],
            }),
          );
          break;
        default:
          break;
      }
    }
  }

  private async startTurn(agent: ProjectAgent, chatId: string, requested: Record<string, any>): Promise<void> {
    const chat = agent.engine.chat(chatId);
    if (!chat) return;
    const message = chat.messages.find((known) => known.id === requested.messageId);
    const steer = requested.steer === true;
    const selection = await this.resolveModel((requested.modelSelection as ModelSelection | undefined) ?? chat.modelSelection);
    const known = selection.provider === "outside" ? undefined : await this.deps.providerCommands?.(selection.provider).catch(() => undefined);
    const command = isProviderCommand(message?.text ?? "", message?.attachments?.length ?? 0, known);
    if (!steer) {
      this.activeTurns.set(chatId, {
        turnId: String(requested.turnId),
        turnCount: Number(requested.turnCount),
        interactionMode: requested.interactionMode,
        startedAt: Date.now(),
        model: selection.model,
        command,
      });
      if (Number(requested.turnCount) === 1 && message?.context?.selection.length) {
        await this.tag(agent.slug, chatId, await this.artifactsAmong(agent.slug, message.context.selection));
      }
    }
    try {
      const records = await this.deps.rooms.read(agent.slug);
      const preamble = command ? "" : await this.preamble(agent, chat, message?.context?.selection ?? [], message?.context?.elements ?? [], message?.attachments ?? [], records);
      const live = this.providers.has(chatId);
      if (!live) await this.internal(agent, chatId, { type: "thread.session.set", session: { status: "starting", activeTurnId: String(requested.turnId), lastError: null } });
      const current = agent.engine.chat(chatId) ?? chat;
      const session = await this.sessionShape(agent, current);
      if (!steer && session.working !== undefined) await this.checkpointTurn(chatId, { turnId: String(requested.turnId), turnCount: Number(requested.turnCount) }, session.working);
      await this.providers.ensure(agent.slug, current, session.projectDir, agent.engine, selection, session.shape);
      await this.providers.sendTurn(chatId, {
        chatId,
        turnId: String(requested.turnId),
        turnCount: Number(requested.turnCount),
        text: message?.text ?? "",
        preamble,
        attachments: (message?.attachments ?? []).flatMap((attachment): TurnAttachment[] => {
          const path = this.attachments.path(attachment.id);
          return path === undefined ? [] : [{ ...attachment, path }];
        }),
        modelSelection: selection,
        interactionMode: requested.interactionMode ?? chat.interactionMode,
        steer,
        ...(command ? { command: true } : {}),
      });
    } catch (error) {
      const text = errorText(error);
      logError(`chat ${chatId}: could not start the turn: ${text}`);
      await this.activity(agent, chatId, {
        id: `start-failed:${randomUUID()}`,
        tone: "error",
        kind: "provider.turn.start.failed",
        summary: "The agent could not start",
        payload: { message: text },
        turnId: String(requested.turnId),
        createdAt: new Date().toISOString(),
      });
      await this.settle(agent, chatId, { state: "failed", errorMessage: text });
    }
  }

  private async resolveModel(selection: ModelSelection): Promise<ModelSelection> {
    if (selection.model !== "" || selection.provider === "outside") return selection;
    const model = await this.deps.defaultModel(selection.provider).catch(() => undefined);
    return model === undefined ? selection : { ...selection, model };
  }

  private async preamble(
    agent: ProjectAgent,
    chat: Chat,
    selection: ReadonlyArray<string>,
    elements: ReadonlyArray<ElementChip>,
    attachments: ReadonlyArray<MessageAttachment>,
    records: ReadonlyArray<TLRecord>,
  ): Promise<string> {
    const byId = new Map(records.map((item) => [item.id as string, item]));
    const selected: SelectedShape[] = [];
    for (const id of selection) {
      const shape = byId.get(id);
      if (!shape || shape.typeName !== "shape") continue;
      const props = record(shape.props);
      const asset = typeof props.assetId === "string" ? byId.get(props.assetId) : undefined;
      selected.push({
        kind: shapeKind(shape.type),
        id: agentShapeId(id),
        label: selectionLabel({
          ...(typeof props.title === "string" ? { title: props.title } : {}),
          ...(typeof props.fileName === "string" ? { fileName: props.fileName } : typeof record(record(asset).props).name === "string" ? { fileName: record(record(asset).props).name } : {}),
          ...(props.richText !== undefined ? { text: plainText(props.richText) } : {}),
        }),
      });
    }
    let note: string | undefined;
    if (chat.lastClock !== null) {
      note = changeNote(await this.deps.rooms.changeLog(agent.slug, chat.lastClock), chat.id);
    }
    const listed = new Map<string, { shapeId: string; kind: "page" | "motion" | "screen"; label: string }>();
    const chips = elements.map((chip) => ({ ...chip, shapeId: agentShapeId(chip.shapeId) }));
    for (const chip of chips) {
      const shape = byId.get(roomShapeId(chip.shapeId));
      if (shape === undefined || shape.typeName !== "shape" || listed.has(chip.shapeId)) continue;
      const props = record(shape.props);
      if (shape.type === "screen") {
        if (!this.deps.features.has("repositories")) continue;
        const facts = editorTabFacts({ type: shape.type, props }, { screens: true });
        listed.set(chip.shapeId, { shapeId: chip.shapeId, kind: "screen", label: facts?.title ?? "" });
        continue;
      }
      const kind = shapeKind(shape.type);
      if (kind !== "page" && kind !== "motion") continue;
      listed.set(chip.shapeId, { shapeId: chip.shapeId, kind, label: selectionLabel({ ...(typeof props.title === "string" ? { title: props.title } : {}), ...(typeof props.fileName === "string" ? { fileName: props.fileName } : {}) }) ?? "" });
    }
    const elementsPart = elementContext(chips, [...listed.values()]);
    return buildPreamble({
      selected,
      elements: elementsPart,
      changeNote: note,
      attachments: attachments.flatMap((attachment) => {
        const path = this.attachments.path(attachment.id);
        return path === undefined ? [] : [{ kind: attachment.kind, name: attachment.name, path }];
      }),
    });
  }

  private answerFiles(byQuestion: Record<string, unknown>): Record<string, PreambleAttachment[]> {
    const files: Record<string, PreambleAttachment[]> = {};
    for (const [question, attached] of Object.entries(byQuestion)) {
      files[question] = (Array.isArray(attached) ? (attached as MessageAttachment[]) : []).flatMap((attachment) => {
        const path = this.attachments.path(attachment.id);
        return path === undefined ? [] : [{ kind: attachment.kind, name: attachment.name, path }];
      });
    }
    return files;
  }

  private async interrupt(agent: ProjectAgent, chatId: string): Promise<void> {
    const chat = agent.engine.chat(chatId);
    if (chat?.latestTurn?.state !== "running") return;
    const interrupted = await this.providers.interrupt(chatId, chat.latestTurn.turnId).catch(() => false);
    if (!interrupted) {
      await this.clearRequests(agent, chat);
      await this.settle(agent, chatId, { state: "interrupted" });
    }
  }

  private async idleClosed(project: string, chatId: string): Promise<void> {
    const agent = this.settledAgents.get(project);
    if (!agent) return;
    await this.internal(agent, chatId, { type: "thread.session.set", session: { status: "stopped", activeTurnId: null, lastError: null } });
  }

  private onRuntimeEvent(chatId: string, draft: RuntimeEventDraft): void {
    const project = this.chatProjects.get(chatId);
    const agent = project === undefined ? undefined : this.settledAgents.get(project);
    if (!agent) return;
    const event: RuntimeEvent = {
      ...draft,
      eventId: randomUUID(),
      provider: this.eventProvider(agent.engine.chat(chatId)?.modelSelection.provider),
      threadId: chatId,
      createdAt: new Date().toISOString(),
    };
    agent.ingestion = agent.ingestion.then(() => this.ingest(agent, event)).catch((error: unknown) => logError(`chat ${chatId}: ${errorText(error)}`));
  }

  private async ingest(agent: ProjectAgent, event: RuntimeEvent): Promise<void> {
    const chatId = event.threadId;
    const chat = agent.engine.chat(chatId);
    if (!chat || chat.deletedAt !== null) return;
    const p = record(event.payload);
    const turnId = event.turnId ?? chat.latestTurn?.turnId ?? null;
    const now = event.createdAt;
    const activity = (tone: ActivityInput["tone"], kind: string, summary: string, payload: unknown) =>
      this.activity(agent, chatId, { id: event.eventId, tone, kind, summary, payload, turnId, createdAt: now });
    switch (event.type) {
      case "session.started":
        await activity("info", "session.started", "Session started", { resumed: p.resume !== undefined });
        return;
      case "session.configured":
        await activity("info", "session.configured", "Session configured", p);
        return;
      case "thread.started":
        if (p.resumeCursor !== undefined) this.providers.saveCursor(chatId, p.resumeCursor);
        return;
      case "thread.token-usage.updated":
        await activity("info", "context-window.updated", "Context window updated", p);
        return;
      case "turn.started":
        recordActivity("chat.turn.running", { project: agent.slug, chat: chatId, turnId });
        await this.internal(agent, chatId, { type: "thread.session.set", session: { status: "running", activeTurnId: turnId, lastError: null } });
        return;
      case "turn.completed":
      case "turn.aborted":
        await this.settle(agent, chatId, {
          state: event.type === "turn.aborted" ? "interrupted" : ((p.state as TurnOutcome | undefined) ?? "completed"),
          ...(typeof p.errorSubtype === "string" ? { errorSubtype: p.errorSubtype } : {}),
          ...(typeof p.errorMessage === "string" ? { errorMessage: p.errorMessage } : {}),
          ...(p.usage !== undefined ? { usage: p.usage } : {}),
          ...(typeof p.totalCostUsd === "number" ? { totalCostUsd: p.totalCostUsd } : {}),
        });
        return;
      case "turn.plan.updated":
        await activity("info", "turn.plan.updated", "Plan updated", p);
        return;
      case "turn.proposed.delta":
        return;
      case "turn.proposed.completed": {
        const planMarkdown = typeof p.planMarkdown === "string" ? p.planMarkdown.trim() : "";
        const turn = chat.turns.find((known) => known.turnId === turnId) ?? chat.turns.at(-1);
        if (planMarkdown === "" || !turn) return;
        await this.internal(agent, chatId, { type: "thread.proposed-plan.upsert", planId: `plan:${chatId}:turn:${turn.turnCount}`, turnId: turn.turnId, planMarkdown });
        return;
      }
      case "content.delta": {
        const delta = typeof p.delta === "string" ? p.delta : "";
        if (delta === "") return;
        const itemId = event.itemId ?? turnId ?? "message";
        if (p.streamKind === "assistant_text") {
          await this.internal(agent, chatId, { type: "thread.message.assistant.delta", messageId: `assistant:${itemId}`, turnId, delta });
        } else if (p.streamKind === "reasoning_text" || p.streamKind === "reasoning_summary_text") {
          await this.internal(agent, chatId, { type: "thread.message.reasoning.delta", messageId: `reasoning:${itemId}`, turnId, delta });
        }
        return;
      }
      case "item.started":
      case "item.updated":
      case "item.completed": {
        const itemType = String(p.itemType ?? classifyToolItem(String(p.title ?? "")));
        if (itemType === "assistant_message") {
          if (event.type !== "item.completed") return;
          const messageId = `assistant:${event.itemId ?? turnId}`;
          if (!chat.messages.some((message) => message.id === messageId) && typeof p.text !== "string") return;
          await this.internal(agent, chatId, { type: "thread.message.assistant.complete", messageId, turnId, ...(typeof p.text === "string" ? { text: p.text } : {}) });
          return;
        }
        if (itemType === "reasoning") {
          if (event.type !== "item.completed") return;
          const messageId = `reasoning:${event.itemId ?? turnId}`;
          if (!chat.messages.some((message) => message.id === messageId) && typeof p.text !== "string") return;
          await this.internal(agent, chatId, { type: "thread.message.reasoning.complete", messageId, turnId, ...(typeof p.text === "string" ? { text: p.text } : {}) });
          return;
        }
        const kind = event.type === "item.started" ? "tool.started" : event.type === "item.updated" ? "tool.updated" : "tool.completed";
        await activity("tool", kind, String(p.title ?? itemType), { itemId: event.itemId, ...p, itemType });
        return;
      }
      case "request.opened":
        this.providers.busy(chatId);
        await activity("approval", "approval.requested", "Approval requested", { requestId: event.requestId, ...p });
        return;
      case "request.resolved":
        await activity("approval", "approval.resolved", "Approval resolved", { requestId: event.requestId, ...p });
        return;
      case "user-input.requested":
        await activity("info", "user-input.requested", "User input requested", { requestId: event.requestId, ...p });
        return;
      case "user-input.resolved":
        await activity("info", "user-input.resolved", "User input submitted", { requestId: event.requestId, ...p });
        return;
      case "task.started":
      case "task.progress":
      case "task.completed":
        await activity("info", event.type, String(p.title ?? p.description ?? "Task"), p);
        return;
      case "account.rate-limits.updated":
        await activity(p.status === "rejected" ? "error" : "info", "rate-limit", "Usage limit", {
          status: p.status,
          ...(typeof p.resetsAt === "string" ? { resetsAt: p.resetsAt } : {}),
        });
        return;
      case "runtime.retry":
        await activity("info", "retry", "Retrying", { attempt: p.attempt, maxRetries: p.maxRetries, delayMs: p.delayMs, status: p.status });
        return;
      case "runtime.warning":
        await activity("info", "runtime.warning", String(p.message ?? "Warning").slice(0, 120), p);
        return;
      case "runtime.error":
        await activity("error", "runtime.error", "Runtime error", p);
        return;
      case "session.exited":
        void this.providers.serial(chatId, () => this.providers.stop(chatId, "closed"));
        if (chat.latestTurn?.state === "running") {
          await this.clearRequests(agent, chat);
          await this.settle(agent, chatId, { state: "failed", errorMessage: typeof p.detail === "string" ? p.detail : "The agent session ended unexpectedly." });
        }
        return;
      case "session.state.changed":
        return;
    }
  }

  private async settle(
    agent: ProjectAgent,
    chatId: string,
    outcome: { state: TurnOutcome; errorSubtype?: string; errorMessage?: string; usage?: unknown; totalCostUsd?: number },
  ): Promise<void> {
    const chat = agent.engine.chat(chatId);
    const turn = chat?.latestTurn;
    if (!chat || !turn || turn.state !== "running") return;
    const failed = outcome.state === "failed";
    const interrupted = outcome.state === "interrupted" || outcome.state === "cancelled";
    let sentence: string | undefined;
    const startedAt = this.activeTurns.get(chatId)?.turnId === turn.turnId ? this.activeTurns.get(chatId)!.startedAt : undefined;
    recordActivity("chat.turn.end", {
      project: agent.slug,
      chat: chatId,
      turn: turn.turnCount,
      state: outcome.state,
      ...(startedAt === undefined ? {} : { ms: Date.now() - startedAt }),
      ...(failed ? { error: failureSentence({ subtype: outcome.errorSubtype, message: outcome.errorMessage }), ...(outcome.errorSubtype === undefined ? {} : { errorSubtype: outcome.errorSubtype }) } : {}),
    });
    if (failed) {
      sentence = failureSentence({ subtype: outcome.errorSubtype, message: outcome.errorMessage });
      const current = [...chat.messages].reverse().find((message) => message.role === "assistant" && message.turnId === turn.turnId);
      const messageId = current?.id ?? `assistant:${turn.turnId}:failure`;
      const lead = current !== undefined && current.text.trim() !== "" ? "\n\n" : "";
      await this.internal(agent, chatId, { type: "thread.message.assistant.delta", messageId, turnId: turn.turnId, delta: `${lead}${sentence}` });
      await this.internal(agent, chatId, { type: "thread.message.assistant.complete", messageId, turnId: turn.turnId });
    }
    for (const message of agent.engine.chat(chatId)?.messages ?? []) {
      if (message.streaming && message.turnId === turn.turnId) {
        await this.internal(agent, chatId, {
          type: message.role === "reasoning" ? "thread.message.reasoning.complete" : "thread.message.assistant.complete",
          messageId: message.id,
          turnId: turn.turnId,
        });
      }
    }
    const active = this.activeTurns.get(chatId);
    const command = active?.turnId === turn.turnId && active.command;
    const clock = command ? null : await this.deps.rooms.clock(agent.slug).catch(() => null);
    await this.noteCodeChanges(agent, chatId, turn);
    await this.internal(agent, chatId, { type: "thread.turn.settle", turnCount: turn.turnCount, clock, ...(outcome.usage === undefined ? {} : { usage: outcome.usage }) });
    await this.internal(agent, chatId, { type: "thread.turn.files.complete", turnCount: turn.turnCount, files: agent.turnChanges.files(chatId, turn.turnCount) });
    await writeTurnSidecar(agent.folder, {
      chatId,
      turn: turn.turnCount,
      provider: chat.modelSelection.provider,
      model: active?.turnId === turn.turnId ? active.model : chat.modelSelection.model,
      usage: outcome.usage ?? {},
      ...(outcome.totalCostUsd === undefined ? {} : { estimatedUsd: outcome.totalCostUsd }),
      ...(active?.turnId === turn.turnId ? { durationMs: Date.now() - active.startedAt } : {}),
    }).catch((error: unknown) => logError(`chat ${chatId}: could not write the turn sidecar: ${errorText(error)}`));
    await this.internal(agent, chatId, {
      type: "thread.session.set",
      session: { status: failed ? "error" : interrupted ? "interrupted" : "ready", activeTurnId: null, lastError: sentence ?? null },
    });
    if (active?.turnId === turn.turnId) this.activeTurns.delete(chatId);
    if (interrupted || !this.providers.has(chatId)) {
      void this.providers.serial(chatId, () => this.providers.stop(chatId, interrupted ? "interrupted" : "closed"));
    } else {
      this.providers.quiet(chatId);
    }
    const held = this.heldMentions.get(chatId) ?? [];
    this.heldMentions.delete(chatId);
    void (async () => {
      for (const mention of held) {
        await this.startCommentTurn(mention.project, mention.threadId, mention.provider).catch((error: unknown) => logError(`comment mention in ${mention.project}: ${errorText(error)}`));
      }
    })();
    const settled = agent.engine.chat(chatId);
    if (turn.turnCount === 1 && outcome.state === "completed" && settled && settled.titledBy !== "user") void this.title(agent, settled);
  }

  async writeText(provider: AgentProvider, input: { readonly projectDir: string; readonly system: string; readonly prompt: string }): Promise<string | undefined> {
    const adapter = this.adapterFor(provider);
    const environment = adapter.provider === "scripted" ? undefined : await this.deps.runEnvironment(provider);
    return adapter.write({ ...input, modelSelection: { provider, model: "", traits: {} }, ...(environment === undefined ? {} : { environment }) });
  }

  private async title(agent: ProjectAgent, chat: Chat): Promise<void> {
    if (chat.modelSelection.provider === "outside") return;
    try {
      const first = chat.messages.find((message) => message.role === "user")?.text ?? "";
      const answer = chat.messages.find((message) => message.role === "assistant" && message.turnId === chat.latestTurn?.turnId)?.text ?? "";
      const adapter = this.adapterFor(chat.modelSelection.provider);
      const environment = adapter.provider === "scripted" ? undefined : await this.deps.runEnvironment(chat.modelSelection.provider);
      const title = await adapter.title({
        chatId: chat.id,
        projectDir: agent.folder,
        modelSelection: chat.modelSelection,
        firstMessage: first,
        answer: answer.slice(0, 400),
        ...(environment === undefined ? {} : { environment }),
      });
      if (title === undefined || agent.engine.chat(chat.id)?.titledBy === "user") return;
      await this.internal(agent, chat.id, { type: "thread.title.generate.complete", title });
    } catch (error) {
      logInfo(`chat ${chat.id}: no title: ${errorText(error)}`);
    }
  }

  private async revertOne(agent: ProjectAgent, chatId: string, turn: number): Promise<{ restored: string[]; skipped: Array<{ id: string; by: SkippedBy }> }> {
    const rows = agent.turnChanges.rows(chatId, turn);
    const shapeRows = rows.filter((row) => !row.shapeId.startsWith("kit:"));
    const kitRows = rows.filter((row) => row.shapeId.startsWith("kit:"));
    const records = await this.deps.rooms.read(agent.slug);
    const current = new Map(records.map((item) => [item.id as string, item]));
    const earliest = rows.reduce((least, row) => Math.min(least, row.lastClock), Number.POSITIVE_INFINITY);
    const log = rows.length === 0 ? [] : await this.deps.rooms.changeLog(agent.slug, Number.isFinite(earliest) ? earliest : 0);
    const plan = planRevert(chatId, shapeRows, current, log);
    const kitPlan = planKitRevert(chatId, kitRows, kitOf(records), log);
    const put = [...plan.change.put];
    if (kitPlan.changed) put.push(withKit(records, kitPlan.kit));
    if (put.length > 0 || plan.change.remove.length > 0) {
      await this.deps.rooms.apply(agent.slug, { put, remove: plan.change.remove }, { kind: "server", id: `revert:${chatId}:${turn}` });
    }
    return { restored: [...plan.restored, ...kitPlan.restored], skipped: [...plan.skipped, ...kitPlan.skipped] };
  }

  private async revertTurn(agent: ProjectAgent, chatId: string, turn: number): Promise<void> {
    try {
      const { restored, skipped } = await this.revertOne(agent, chatId, turn);
      await this.internal(agent, chatId, { type: "thread.turn.reverted.complete", turnCount: turn, restored, skipped });
    } catch (error) {
      logError(`chat ${chatId}: could not revert turn ${turn}: ${errorText(error)}`);
      await this.activity(agent, chatId, {
        id: `revert-failed:${randomUUID()}`,
        tone: "error",
        kind: "revert.failed",
        summary: "Could not revert the turn",
        payload: { turnCount: turn, message: errorText(error) },
        turnId: agent.engine.chat(chatId)?.turns.find((known) => known.turnCount === turn)?.turnId ?? null,
        createdAt: new Date().toISOString(),
      });
    }
  }

  private async revertToCheckpoint(
    agent: ProjectAgent,
    chatId: string,
    rewind: { keep: number; restoreCanvas: boolean; dropped: number; revertTurns: ReadonlyArray<number> },
  ): Promise<void> {
    const chat = agent.engine.chat(chatId);
    if (!chat) return;
    try {
      if (rewind.restoreCanvas) {
        const restored: string[] = [];
        const skipped: Array<{ id: string; by: SkippedBy }> = [];
        for (const turn of rewind.revertTurns) {
          const outcome = await this.revertOne(agent, chatId, turn);
          restored.push(...outcome.restored);
          skipped.push(...outcome.skipped);
        }
        await this.activity(agent, chatId, {
          id: `checkpoint-reverted:${randomUUID()}`,
          tone: "info",
          kind: "checkpoint.reverted",
          summary: "Rewound the canvas",
          payload: { turnCount: rewind.keep, restored, skipped },
          turnId: null,
          createdAt: new Date().toISOString(),
        });
      }
    } catch (error) {
      logError(`chat ${chatId}: could not restore the canvas: ${errorText(error)}`);
    }
    if (rewind.dropped > 0) {
      await this.sessionShape(agent, chat)
        .then((session) => this.providers.ensure(agent.slug, chat, session.projectDir, agent.engine, chat.modelSelection, session.shape))
        .then(() => this.providers.rollback(chatId, rewind.dropped))
        .catch((error: unknown) => logError(`chat ${chatId}: rollback: ${errorText(error)}`));
    }
    agent.turnChanges.dropAfter(chatId, rewind.keep);
    if (rewind.dropped > 0) await this.sweepCheckpoints(agent);
  }

  async searchThreads(project: string, query: string, limit: number | undefined): Promise<ThreadSearchMatch[]> {
    const agent = await this.project(project);
    return searchChats(Object.values(agent.engine.model.chats), query, limit ?? SEARCH_LIMIT_MAX);
  }

  async turnDiff(project: string, chatId: string, from: number, to: number, ignoreWhitespace: boolean): Promise<{ files: ArtifactDiffFile[] }> {
    const agent = await this.project(project);
    const chat = agent.engine.chat(chatId);
    if (!chat || chat.deletedAt !== null) throw new DispatchError("not_found", "That chat does not exist.");
    if (to < from) throw new DispatchError("bad_request", "A diff runs from an earlier turn to a later one.");
    return { files: await artifactDiff(agent.turnChanges, agent.folder, chatId, from, to, ignoreWhitespace) };
  }

  async chat(project: string, chatId: string): Promise<Chat | undefined> {
    return (await this.project(project)).engine.chat(chatId);
  }

  summaries(agent: ProjectAgent) {
    return Object.values(agent.engine.model.chats)
      .filter((chat) => chat.deletedAt === null)
      .map(chatSummary);
  }

  async stopAll(): Promise<void> {
    for (const adapter of this.adapters.values()) await adapter.stopAll().catch(() => undefined);
  }
}
