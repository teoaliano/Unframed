import type { Traits } from "./chatModel.ts";
import { CLAUDE_EFFORTS, defaultModel, type AgentProvider, type Effort, type ModelRow } from "./providerStatus.ts";

export const AGENT_DEFAULTS_KEY = "agent.defaults";

export interface AgentDefault {
  readonly model?: string;
  readonly effort?: Effort;
}

export type AgentDefaults = Readonly<Partial<Record<AgentProvider, AgentDefault>>>;

const isEffort = (value: unknown): value is Effort => typeof value === "string" && (CLAUDE_EFFORTS as ReadonlyArray<string>).includes(value);

const agentDefaultOf = (value: unknown): AgentDefault | undefined => {
  if (typeof value !== "object" || value === null) return undefined;
  const { model, effort } = value as Record<string, unknown>;
  const read = { ...(typeof model === "string" && model !== "" ? { model } : {}), ...(isEffort(effort) ? { effort } : {}) };
  return Object.keys(read).length > 0 ? read : undefined;
};

export const agentDefaultsOf = (value: unknown): AgentDefaults => {
  if (typeof value !== "object" || value === null) return {};
  const record = value as Record<string, unknown>;
  const claude = agentDefaultOf(record.claude);
  const codex = agentDefaultOf(record.codex);
  return { ...(claude ? { claude } : {}), ...(codex ? { codex } : {}) };
};

export const defaultModelOf = (rows: ReadonlyArray<ModelRow>, chosen: AgentDefault | undefined): string | undefined =>
  chosen?.model !== undefined && rows.some((row) => row.id === chosen.model) ? chosen.model : defaultModel(rows);

export const defaultEffortOf = (row: ModelRow | undefined, chosen: string | undefined): Effort | undefined => {
  if (!row) return undefined;
  const levels = row.efforts.filter(isEffort);
  return [chosen, row.defaultEffort, "high"].find((level): level is Effort => isEffort(level) && levels.includes(level)) ?? levels[0];
};

export const withDefaultEffort = (traits: Traits, row: ModelRow | undefined, chosen: string | undefined): Traits => {
  if (traits.effort !== undefined) return traits;
  const effort = defaultEffortOf(row, chosen);
  return effort === undefined ? traits : { ...traits, effort };
};
