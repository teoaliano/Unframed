import { applyKitOps, type KitOp } from "./ops.ts";
import { cssName, resolve } from "./runtime.ts";
import { TOKEN_TYPES, type Kit, type Token, type TokenType } from "./types.ts";

export const KIT_EXTRACT_SYSTEM_PROMPT =
  'You turn a brand file into design tokens. Answer with one JSON object and nothing else: {"name": string, "modes": string[], "tokens": [{"path": string, "type": "color" | "dimension" | "fontFamily" | "fontWeight" | "textStyle" | "shadow" | "duration" | "easing", "value"?: any, "values"?: {mode: any}}]}. Paths are lowercase segments joined by "/", starting with color, space, radius, size, font, text, shadow, duration or ease. A token with one value for every mode takes value; one that differs by mode takes values. A textStyle value is {"fontFamily", "fontSize", "fontWeight", "lineHeight", "letterSpacing"}. When the file has light and dark themes, make them the modes "light" and "dark"; otherwise use the one mode "default". Take every colour, type style, spacing step, radius, shadow and motion value the file states, with the exact value it gives. Invent nothing the file does not state.';

export const KIT_EXTRACT_PROMPT = "Extract the design tokens from this brand file:\n\n<brand file>";

export const KIT_SUMMARY_SYSTEM_PROMPT =
  "You summarise a brand's design guidance for an image or video model. Answer with the summary alone: about 60 words of plain prose on the look and feel, the composition and what to avoid. Leave out colour values and font names; they are given separately.";

export const KIT_SUMMARY_PROMPT = "Summarise the design guidance of the brand <name>:\n\n<guidance>";

export const kitExtractPrompt = (brandFile: string): string => KIT_EXTRACT_PROMPT.replace("<brand file>", () => brandFile);

export const kitSummaryPrompt = (name: string, guidance: string): string => KIT_SUMMARY_PROMPT.replace("<name>", () => name).replace("<guidance>", () => guidance);

export interface Extraction {
  readonly name?: string;
  readonly modes: ReadonlyArray<string>;
  readonly tokens: ReadonlyArray<Token>;
}

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);

export const parseExtraction = (answer: string): Extraction | undefined => {
  const fenced = /```(?:json)?\s*\n([\s\S]*?)\n```/.exec(answer)?.[1];
  const text = fenced ?? answer.slice(answer.indexOf("{"), answer.lastIndexOf("}") + 1);
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return undefined;
  }
  if (!isRecord(parsed) || !Array.isArray(parsed.tokens)) return undefined;
  const modes = Array.isArray(parsed.modes) ? parsed.modes.filter((mode): mode is string => typeof mode === "string" && mode.trim() !== "") : [];
  const tokens: Token[] = [];
  for (const entry of parsed.tokens) {
    if (!isRecord(entry) || typeof entry.path !== "string" || !(TOKEN_TYPES as readonly string[]).includes(entry.type as string)) continue;
    const type = entry.type as TokenType;
    if (isRecord(entry.values)) tokens.push({ path: entry.path, type, values: entry.values as NonNullable<Token["values"]> });
    else if (entry.value !== undefined) tokens.push({ path: entry.path, type, value: entry.value as NonNullable<Token["value"]> });
  }
  return { ...(typeof parsed.name === "string" && parsed.name.trim() !== "" ? { name: parsed.name.trim() } : {}), modes: modes.length === 0 ? ["default"] : modes, tokens };
};

export const extractionDraft = (base: Kit, extraction: Extraction): { readonly kit: Kit; readonly added: number; readonly skipped: number } => {
  let kit = base;
  const wanted = extraction.modes.filter((mode) => !kit.modes.includes(mode));
  if (kit.tokens.length === 0 && wanted.length > 0 && kit.modes.length === 1 && kit.modes[0] === "default") {
    const [first, ...rest] = extraction.modes;
    const renamed = applyKitOps(kit, [{ op: "renameMode", name: "default", to: first! }, ...rest.map((name): KitOp => ({ op: "addMode", name }))]);
    if (renamed.ok && renamed.kit !== null) kit = renamed.kit;
  } else {
    for (const name of wanted) {
      const added = applyKitOps(kit, [{ op: "addMode", name }]);
      if (added.ok && added.kit !== null) kit = added.kit;
    }
  }
  let added = 0;
  let skipped = 0;
  for (const token of extraction.tokens) {
    const values = token.values === undefined ? undefined : Object.fromEntries(Object.entries(token.values).filter(([mode]) => kit.modes.includes(mode)));
    const op: KitOp = values === undefined || Object.keys(values).length === 0 ? { op: "setToken", path: token.path, type: token.type, value: token.value ?? Object.values(token.values ?? {})[0]! } : { op: "setToken", path: token.path, type: token.type, values };
    const next = applyKitOps(kit, [op]);
    if (!next.ok || next.kit === null) {
      skipped++;
      continue;
    }
    kit = next.kit;
    added++;
  }
  return { kit, added, skipped };
};

const escape = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

export const referenceValues = (guidance: string, kit: Kit): string => {
  const owners = new Map<string, string | null>();
  for (const token of kit.tokens) {
    if (token.type !== "color") continue;
    const value = resolve(kit, token.path, kit.modes[0]);
    if (typeof value !== "string" || !/^#[0-9a-f]{3,8}$/i.test(value)) continue;
    const key = value.toLowerCase();
    owners.set(key, owners.has(key) ? null : token.path);
  }
  let text = guidance;
  for (const [value, path] of owners) {
    if (path === null) continue;
    text = text.replace(new RegExp(`(?<![\\w#-])${escape(value)}(?![0-9a-f\\w])`, "gi"), `var(${cssName(path)})`);
  }
  return text;
};
