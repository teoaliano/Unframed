import { execFile } from "node:child_process";
import { readdirSync } from "node:fs";
import { rm, stat } from "node:fs/promises";
import { homedir } from "node:os";
import { chromeCandidates } from "@unframed/domain";
import type { TestRenderer } from "../config.ts";
import { makeChromeProfile } from "./chromeProfiles.ts";

const versionsIn = (dir: string): string[] => {
  try {
    return readdirSync(dir, { withFileTypes: true })
      .filter((entry) => entry.isDirectory())
      .map((entry) => entry.name);
  } catch {
    return [];
  }
};

const isFile = (path: string) => stat(path).then((info) => info.isFile(), () => false);

/**
 * The Chromium this machine has, for renders, snapshots and the agent's previews: the first
 * candidate that exists, `UNFRAMED_CHROME_PATH` first (skipped when it does not exist).
 */
export const findChrome = async (options: { readonly chromePath: string | undefined; readonly platform: NodeJS.Platform; readonly testRenderer: TestRenderer | undefined }): Promise<string | undefined> => {
  if (options.testRenderer === "no-chrome") return undefined;
  const env = { ...process.env, UNFRAMED_CHROME_PATH: options.chromePath };
  for (const candidate of chromeCandidates({ platform: options.platform, env, home: homedir(), versionsIn })) {
    if (await isFile(candidate)) return candidate;
  }
  return undefined;
};

/**
 * What Chrome prints (stdout and stderr) when it starts headless, with its sandbox, on a
 * blank page. Puppeteer drops that output when a launch fails, and it is the only place
 * Chrome says why.
 */
export const probeChrome = async (executablePath: string): Promise<string> => {
  const profile = await makeChromeProfile();
  try {
    return await new Promise<string>((resolve) => {
      execFile(
        executablePath,
        ["--headless", `--user-data-dir=${profile}`, "--no-first-run", "--dump-dom", "about:blank"],
        { timeout: 10_000, killSignal: "SIGKILL", maxBuffer: 4 * 1024 * 1024 },
        (_error, stdout, stderr) => resolve(`${stdout}\n${stderr}`),
      );
    });
  } finally {
    await rm(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }).catch(() => undefined);
  }
};
