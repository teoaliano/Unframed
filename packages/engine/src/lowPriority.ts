import { existsSync } from "node:fs";

export const BACKGROUND_NICENESS = 10;

const NICE_PATHS = ["/usr/bin/nice", "/bin/nice"] as const;

let nice: string | null | undefined;

const nicePath = (): string | undefined => {
  nice ??= process.platform === "win32" ? null : (NICE_PATHS.find((path) => existsSync(path)) ?? null);
  return nice ?? undefined;
};

export const atLowPriority = (file: string, args: readonly string[]): { readonly file: string; readonly args: string[] } => {
  const path = nicePath();
  return path === undefined ? { file, args: [...args] } : { file: path, args: ["-n", String(BACKGROUND_NICENESS), file, ...args] };
};
