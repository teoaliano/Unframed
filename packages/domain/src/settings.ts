import { ELEVENLABS_KEY, OPENROUTER_KEY, VERCEL_KEY } from "./providerKeys.ts";

/**
 * The settings variables: the ones that may appear in `.env`, where a `.env` value beats
 * the process environment. Hosting and test variables are not here: they are read from
 * the process environment only.
 */
export const SETTINGS_DEFAULTS = {
  OPENROUTER_IMAGE_MODEL: "openai/gpt-image-2",
  OPENROUTER_TEXT_MODEL: "google/gemini-3.5-flash-lite",
  OPENROUTER_VIDEO_MODEL: "bytedance/seedance-2.0",
  ELEVENLABS_AUDIO_MODEL: "eleven_v4",
  AI_GATEWAY_IMAGE_MODEL: "bfl/flux-kontext-pro",
  AI_GATEWAY_TEXT_MODEL: "google/gemini-3.5-flash-lite",
  OUTPUT_DIR: "./output",
  PORT: 8787,
  IPAD_PORT: 18790,
} as const;

export type EnvVars = Readonly<Record<string, string | undefined>>;

/** The values the running engine uses. `outputDir` is as written, not yet resolved. */
export interface EffectiveSettings {
  readonly key: string;
  readonly imageModel: string;
  readonly textModel: string;
  readonly videoModel: string;
  readonly vercelKey: string;
  readonly vercelImageModel: string;
  readonly vercelTextModel: string;
  readonly elevenLabsKey: string;
  readonly audioModel: string;
  readonly outputDir: string;
  readonly claudePath: string;
  readonly codexPath: string;
  readonly claudeConfigDir: string;
  readonly ipadAccess: string;
  readonly ipadPort: string;
  readonly nativeAccess: string;
}

/** A `.env` value, else a process environment value. An empty value counts as unset. */
const pick = (fileVars: EnvVars, processEnv: EnvVars, name: string): string | undefined => {
  for (const source of [fileVars, processEnv]) {
    const value = source[name]?.trim();
    if (value !== undefined && value !== "") return value;
  }
  return undefined;
};

/** Merges the `.env` file's variables over the process environment. The image model falls back to the legacy `OPENROUTER_MODEL`. */
export const effectiveSettings = (fileVars: EnvVars, processEnv: EnvVars): EffectiveSettings => {
  const value = (name: string) => pick(fileVars, processEnv, name);
  return {
    key: value(OPENROUTER_KEY.variable) ?? "",
    imageModel: value("OPENROUTER_IMAGE_MODEL") ?? value("OPENROUTER_MODEL") ?? SETTINGS_DEFAULTS.OPENROUTER_IMAGE_MODEL,
    textModel: value("OPENROUTER_TEXT_MODEL") ?? SETTINGS_DEFAULTS.OPENROUTER_TEXT_MODEL,
    videoModel: value("OPENROUTER_VIDEO_MODEL") ?? SETTINGS_DEFAULTS.OPENROUTER_VIDEO_MODEL,
    vercelKey: value(VERCEL_KEY.variable) ?? "",
    vercelImageModel: value("AI_GATEWAY_IMAGE_MODEL") ?? SETTINGS_DEFAULTS.AI_GATEWAY_IMAGE_MODEL,
    vercelTextModel: value("AI_GATEWAY_TEXT_MODEL") ?? SETTINGS_DEFAULTS.AI_GATEWAY_TEXT_MODEL,
    elevenLabsKey: value(ELEVENLABS_KEY.variable) ?? "",
    audioModel: value("ELEVENLABS_AUDIO_MODEL") ?? SETTINGS_DEFAULTS.ELEVENLABS_AUDIO_MODEL,
    outputDir: value("OUTPUT_DIR") ?? SETTINGS_DEFAULTS.OUTPUT_DIR,
    claudePath: value("CLAUDE_PATH") ?? "",
    codexPath: value("CODEX_PATH") ?? "",
    claudeConfigDir: value("CLAUDE_CONFIG_DIR") ?? "",
    ipadAccess: value("IPAD_ACCESS") ?? "",
    ipadPort: value("IPAD_PORT") ?? "",
    nativeAccess: value("NATIVE_ACCESS") ?? "",
  };
};

/** The API port: an integer from 0 to 65535, `0` meaning OS-assigned, 8787 when unset. */
export const readPort = (
  fileVars: EnvVars,
  processEnv: EnvVars,
): { readonly ok: true; readonly port: number } | { readonly ok: false; readonly value: string } => {
  const value = pick(fileVars, processEnv, "PORT");
  if (value === undefined) return { ok: true, port: SETTINGS_DEFAULTS.PORT };
  const port = /^\d{1,5}$/.test(value) ? Number(value) : Number.NaN;
  return port <= 65535 ? { ok: true, port } : { ok: false, value };
};

/**
 * The preview origin's port when `UNFRAMED_PREVIEW_PORT` is unset: fixed, so a link to an
 * artifact opened in the person's own browser survives a restart. When something else holds
 * it, the engine falls back to an OS-assigned port for that run.
 */
export const PREVIEW_PORT_DEFAULT = 18787;

/**
 * The preview origin's port, from `UNFRAMED_PREVIEW_PORT` in the process environment only
 * (never `.env`): an integer from 0 to 65535, `0` meaning OS-assigned, 18787 when unset.
 */
export const readPreviewPort = (processEnv: EnvVars): { readonly ok: true; readonly port: number } | { readonly ok: false; readonly value: string } => {
  const value = processEnv.UNFRAMED_PREVIEW_PORT?.trim();
  if (value === undefined || value === "") return { ok: true, port: PREVIEW_PORT_DEFAULT };
  const port = /^\d{1,5}$/.test(value) ? Number(value) : Number.NaN;
  return port <= 65535 ? { ok: true, port } : { ok: false, value };
};

export const readIpadPort = (ipadPort: string, options: { readonly allowZero?: boolean } = {}): number => {
  const value = ipadPort.trim();
  if (value === "") return SETTINGS_DEFAULTS.IPAD_PORT;
  if (options.allowZero === true && value === "0") return 0;
  return isIpadPort(value) ? Number(value) : SETTINGS_DEFAULTS.IPAD_PORT;
};

export const isIpadPort = (value: string): boolean => /^\d{4,5}$/.test(value) && Number(value) >= 1024 && Number(value) <= 65535;
