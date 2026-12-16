import { appendFile, mkdir, readdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import {
  checkCanvasTools,
  classifyToolItem,
  isCompactCommand,
  parseScript,
  pickScript,
  preambleMismatch,
  requestTarget,
  scriptTurn,
  UNFRAMED_TOOL_PREFIX,
  type AgentScript,
  type ApprovalDecision,
  type RuntimeEventDraft,
  type ScriptTurn,
} from "@unframed/domain";
import type { AdapterContext, ProviderAdapter, SessionStart, TitleInput, TurnInput, WriteInput } from "../adapter.ts";
import { McpClient } from "../mcp.ts";
import { PermissionGate } from "../permissionGate.ts";
import { errorText } from "../../log.ts";

/** Loads the script file, or every `*.json` in the folder sorted by name. A malformed script fails with its reason. */
export const loadScripts = async (path: string): Promise<AgentScript[]> => {
  const info = await stat(path);
  const files = info.isDirectory()
    ? (await readdir(path))
        .filter((name) => name.endsWith(".json"))
        .sort()
        .map((name) => join(path, name))
    : [path];
  const scripts: AgentScript[] = [];
  for (const file of files) {
    const name = basename(file).replace(/\.json$/, "");
    let json: unknown;
    try {
      json = JSON.parse(await readFile(file, "utf8"));
    } catch (error) {
      throw new Error(`agent script ${name}: ${errorText(error)}`);
    }
    const loaded = parseScript(name, json);
    if (!loaded.ok) throw new Error(loaded.error);
    scripts.push(loaded.script);
  }
  return scripts;
};

interface ScriptedSession {
  readonly chatId: string;
  readonly cwd: string;
  /** The folders granted beyond the project folder, as a session reports them. */
  readonly granted: ReadonlyArray<string>;
  readonly tools: ReadonlyArray<string>;
  readonly script: AgentScript | undefined;
  readonly pickError: string | undefined;
  readonly mcp: McpClient;
  readonly gate: PermissionGate;
  /** Tools the person allowed for the rest of this session, as the SDK keeps session rules. */
  readonly allowed: Set<string>;
  toolsChecked: boolean;
  turn: { readonly turnId: string; readonly abort: AbortController } | undefined;
}

const nothing = () => {};

/**
 * The scripted agent (spec 07): an adapter like the others that replaces the model and
 * nothing else. Its Unframed tool calls go through the real MCP endpoint and handlers, and
 * its provider tool calls through the real permission decision; no provider tool ever runs.
 */
export const scriptedAdapter = (scriptPath: string, context: AdapterContext): ProviderAdapter => {
  const scripts = () => loadScripts(scriptPath);
  const sessions = new Map<string, ScriptedSession>();
  let items = 0;

  const emit = (chatId: string, draft: RuntimeEventDraft) => context.emit(chatId, draft);

  const recordSession = async (input: SessionStart, granted: ReadonlyArray<string>) => {
    const folder = join(context.dataDir, "scripted-agent");
    await mkdir(folder, { recursive: true });
    const record = { url: input.mcp.url, token: input.mcp.token, cwd: input.projectDir, systemPrompt: input.systemPrompt ?? context.systemPrompt, granted, startedAt: new Date().toISOString() };
    await writeFile(join(folder, `${input.chatId}.json`), JSON.stringify(record));
  };

  const runTurn = async (session: ScriptedSession, input: TurnInput, abort: AbortController) => {
    const { chatId, turnId } = input;
    const turn = { turnId };
    const finish = (payload: Record<string, unknown>) => {
      if (session.turn?.turnId === turnId) session.turn = undefined;
      emit(chatId, { type: "turn.completed", ...turn, payload });
    };
    const fail = (message: string) => finish({ state: "failed", errorMessage: message });
    const interrupted = () => abort.signal.aborted;
    emit(chatId, { type: "turn.started", ...turn, payload: {} });

    if (session.script === undefined) return fail(session.pickError ?? "no agent script");
    const script = session.script;
    const picked = scriptTurn(script, input.turnCount);
    if ("error" in picked) return fail(picked.error);
    const step: ScriptTurn = picked.turn;
    const mismatch = preambleMismatch(script, input.turnCount, step, input.preamble);
    if (mismatch) return fail(mismatch);

    if (!session.toolsChecked) {
      session.toolsChecked = true;
      let tools: string[] = [];
      try {
        await session.mcp.initialize();
        tools = (await session.mcp.listTools()).map((name) => `${UNFRAMED_TOOL_PREFIX}${name}`);
      } catch (error) {
        context.log(chatId, `scripted MCP: ${errorText(error)}`);
      }
      const check = checkCanvasTools(session.tools, tools);
      emit(chatId, { type: "session.configured", payload: { tools, foreign: check.foreign, grantedDirectories: session.granted } });
      if (check.failure) return fail(check.failure);
    }

    if (input.command && isCompactCommand(input.text)) {
      const itemId = `compaction-${++items}`;
      emit(chatId, { type: "item.started", ...turn, itemId, payload: { itemType: "context_compaction", status: "inProgress", title: "Compacting context" } });
      emit(chatId, { type: "item.completed", ...turn, itemId, payload: { itemType: "context_compaction", status: "completed", title: "Context compacted" } });
    }

    for (const retry of step.retries ?? []) {
      emit(chatId, { type: "runtime.retry", ...turn, payload: { ...retry } });
    }
    if (step.rateLimit) emit(chatId, { type: "account.rate-limits.updated", ...turn, payload: { ...step.rateLimit } });
    for (const [index, task] of (step.tasks ?? []).entries()) {
      const taskId = `${turnId}:task:${index + 1}`;
      emit(chatId, { type: "task.started", ...turn, payload: { taskId, agentId: taskId, title: task.title, description: task.title } });
      emit(chatId, { type: "task.completed", ...turn, payload: { taskId, agentId: taskId, title: task.title, status: task.status } });
    }
    if (step.question) {
      const answers = await session.gate.ask(step.question.questions, turnId, abort.signal);
      if (answers === undefined || interrupted()) return finish({ state: "interrupted" });
    }

    let text = step.text;
    for (const call of step.provider ?? []) {
      const itemId = `item-${++items}`;
      const itemType = classifyToolItem(call.name, call.input);
      emit(chatId, { type: "item.started", ...turn, itemId, payload: { itemType, status: "inProgress", title: call.name, detail: requestTarget(call.name, call.input), data: { toolName: call.name, input: call.input } } });
      const allowed = session.allowed.has(call.name)
        ? ({ behavior: "allow" } as const)
        : await session.gate.decide({
            toolName: call.name,
            input: call.input,
            turnId,
            runtimeMode: context.runtimeMode(chatId),
            interactionMode: input.interactionMode,
            ...(call.permission === undefined ? {} : { signals: call.permission }),
            signal: abort.signal,
          });
      if (allowed.behavior === "allow") {
        for (const update of allowed.updatedPermissions ?? []) {
          for (const rule of (update.rules as Array<{ toolName?: string }> | undefined) ?? []) if (rule.toolName) session.allowed.add(rule.toolName);
        }
        emit(chatId, { type: "item.completed", ...turn, itemId, payload: { itemType, status: "completed", title: call.name } });
        continue;
      }
      emit(chatId, { type: "item.completed", ...turn, itemId, payload: { itemType, status: "declined", title: call.name, detail: allowed.message } });
      if (allowed.interrupt || interrupted()) return finish({ state: "interrupted" });
      text = step.refusedText ?? "";
      return streamText(input, text, step, finish, interrupted, true);
    }

    for (const [path, content] of Object.entries(step.files ?? {})) {
      const target = join(session.cwd, path);
      if (content === null) await rm(target, { force: true });
      else {
        await mkdir(dirname(target), { recursive: true });
        await writeFile(target, content);
      }
    }

    for (const call of step.tools ?? []) {
      if (interrupted()) return finish({ state: "interrupted" });
      const itemId = `item-${++items}`;
      const toolName = `${UNFRAMED_TOOL_PREFIX}${call.name}`;
      emit(chatId, { type: "item.started", ...turn, itemId, payload: { itemType: "mcp_tool_call", status: "inProgress", title: toolName, data: { toolName, input: call.input } } });
      const detail = toolName === "mcp__unframed__generate" || toolName === "mcp__unframed__node_run" ? await context.generationDetail?.(chatId, call.input, toolName.slice("mcp__unframed__".length)) : undefined;
      const allowed = await session.gate.decide({
        toolName,
        input: call.input,
        ...(detail === undefined ? {} : { detail }),
        turnId,
        runtimeMode: context.runtimeMode(chatId),
        interactionMode: input.interactionMode,
        signal: abort.signal,
      });
      if (allowed.behavior === "deny") {
        emit(chatId, { type: "item.completed", ...turn, itemId, payload: { itemType: "mcp_tool_call", status: "failed", title: toolName, detail: allowed.message, data: { toolName, result: { error: allowed.message } } } });
        continue;
      }
      let result: { value: unknown; isError: boolean };
      try {
        result = await session.mcp.callTool(call.name, call.input);
      } catch (error) {
        result = { value: { error: errorText(error) }, isError: true };
      }
      emit(chatId, {
        type: "item.completed",
        ...turn,
        itemId,
        payload: { itemType: "mcp_tool_call", status: result.isError ? "failed" : "completed", title: toolName, data: { toolName, input: call.input, result: result.value } },
      });
    }

    if (step.plan !== undefined) {
      await session.gate.decide({
        toolName: "ExitPlanMode",
        input: { plan: step.plan },
        turnId,
        runtimeMode: context.runtimeMode(chatId),
        interactionMode: input.interactionMode,
      });
    }
    return streamText(input, text, step, finish, interrupted, false);
  };

  const streamText = async (
    input: TurnInput,
    text: string,
    step: ScriptTurn,
    finish: (payload: Record<string, unknown>) => void,
    interrupted: () => boolean,
    refused: boolean,
  ) => {
    const turn = { turnId: input.turnId };
    if (step.usage) emit(input.chatId, { type: "thread.token-usage.updated", ...turn, payload: { usage: { ...step.usage } } });
    if (text !== "") {
      const itemId = `message-${++items}`;
      const { parts, gapMs } = refused || step.stream === undefined ? { parts: [text], gapMs: 0 } : step.stream;
      for (const [index, delta] of parts.entries()) {
        if (index > 0) await new Promise((resolve) => setTimeout(resolve, gapMs));
        if (interrupted()) return finish({ state: "interrupted" });
        emit(input.chatId, { type: "content.delta", ...turn, itemId, payload: { streamKind: "assistant_text", delta } });
      }
      emit(input.chatId, { type: "item.completed", ...turn, itemId, payload: { itemType: "assistant_message", status: "completed" } });
    }
    if (step.isError === true && !refused) {
      finish({ state: "failed", ...(step.errorSubtype ? { errorSubtype: step.errorSubtype } : {}), usage: { inputTokens: 0, outputTokens: 0 } });
      return;
    }
    finish({ state: "completed", usage: { inputTokens: 10, outputTokens: text.length } });
  };

  const stop = (chatId: string) => {
    const session = sessions.get(chatId);
    if (!session) return;
    sessions.delete(chatId);
    session.turn?.abort.abort();
    session.gate.cancelAll();
  };

  return {
    provider: "scripted",
    capabilities: { sessionModelSwitch: "in-session", supportsConversationRollback: true },
    async startSession(input: SessionStart) {
      let script: AgentScript | undefined;
      let pickError: string | undefined;
      try {
        const loaded = await scripts();
        // The script a chat started on stays its script, even after its first message is rewound away.
        const kept = (input.resumeCursor as { script?: unknown } | undefined)?.script;
        const picked = loaded.find((known) => known.name === kept);
        if (picked) script = picked;
        else {
          const chosen = pickScript(loaded, input.firstMessage);
          if ("script" in chosen) script = chosen.script;
          else pickError = chosen.error;
        }
      } catch (error) {
        pickError = errorText(error);
      }
      const session: ScriptedSession = {
        chatId: input.chatId,
        cwd: input.projectDir,
        granted: [input.attachmentsDir, ...(input.grantedDirectories ?? [])],
        tools: input.tools ?? context.registeredTools(),
        script,
        pickError,
        mcp: new McpClient(input.mcp.url, input.mcp.token),
        gate: new PermissionGate((draft) => emit(input.chatId, draft)),
        allowed: new Set(),
        toolsChecked: false,
        turn: undefined,
      };
      sessions.set(input.chatId, session);
      await recordSession(input, session.granted).catch(nothing);
      emit(input.chatId, { type: "session.started", payload: input.resumeCursor === undefined ? {} : { resume: input.resumeCursor } });
      return { resumeCursor: { script: script?.name ?? null, resumed: input.resumeCursor !== undefined } };
    },
    async sendTurn(input: TurnInput) {
      const session = sessions.get(input.chatId);
      if (!session) throw new Error("The scripted session is not running.");
      if (input.steer && session.turn) return { turnId: session.turn.turnId };
      const abort = new AbortController();
      session.turn = { turnId: input.turnId, abort };
      void runTurn(session, input, abort).catch((error: unknown) => {
        session.turn = undefined;
        emit(input.chatId, { type: "turn.completed", turnId: input.turnId, payload: { state: "failed", errorMessage: errorText(error) } });
      });
      return { turnId: input.turnId };
    },
    async interruptTurn(chatId: string) {
      const session = sessions.get(chatId);
      if (!session) return;
      session.turn?.abort.abort();
      session.gate.cancelAll();
    },
    async respondToRequest(chatId: string, requestId: string, decision: ApprovalDecision) {
      sessions.get(chatId)?.gate.respond(requestId, decision);
    },
    async respondToUserInput(chatId: string, requestId: string, answers: Readonly<Record<string, unknown>>) {
      sessions.get(chatId)?.gate.answer(requestId, answers);
    },
    async setRuntimeMode() {},
    async rollbackThread(chatId: string, numTurns: number) {
      // Nothing to roll back in a script; the rollback is recorded where a test can read it.
      const folder = join(context.dataDir, "scripted-agent");
      await mkdir(folder, { recursive: true }).catch(nothing);
      await appendFile(join(folder, `${chatId}.rollbacks`), `${numTurns}\n`).catch(nothing);
      return {};
    },
    async stopSession(chatId: string) {
      stop(chatId);
    },
    hasSession: (chatId: string) => sessions.has(chatId),
    async stopAll() {
      for (const chatId of [...sessions.keys()]) stop(chatId);
    },
    async title(input: TitleInput) {
      const picked = pickScript(await scripts(), input.firstMessage);
      if (!("script" in picked)) return undefined;
      const title = picked.script.turns[0]?.title;
      return title === undefined || title.trim() === "" ? undefined : title;
    },
    async write(input: WriteInput) {
      const matched = (await scripts()).find((script) => script.when !== undefined && new RegExp(script.when, "i").test(input.prompt));
      return matched?.turns[0]?.text;
    },
  };
};

