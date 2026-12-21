import { execFile } from "node:child_process";
import type { CliIo } from "./commands.ts";

const TAGS_URL = "https://api.github.com/repos/teoaliano/Unframed/tags?per_page=100";
const INSTALL_URL = "https://raw.githubusercontent.com/teoaliano/Unframed/main/scripts/linux/install.sh";

const TAG = /^engine-v(\d+)\.(\d+)\.(\d+)-dist$/;

export const newestEngineTag = (names: ReadonlyArray<string>): string | undefined => {
  const versions = names.flatMap((name) => {
    const match = TAG.exec(name);
    return match === null ? [] : [{ name, parts: [Number(match[1]), Number(match[2]), Number(match[3])] as const }];
  });
  versions.sort((a, b) => b.parts[0] - a.parts[0] || b.parts[1] - a.parts[1] || b.parts[2] - a.parts[2]);
  const newest = versions[0];
  return newest === undefined ? undefined : `${newest.parts.join(".")}`;
};

export const latestEngineVersion = async (): Promise<string | undefined> => {
  const answer = await fetch(TAGS_URL, { headers: { accept: "application/vnd.github+json" }, signal: AbortSignal.timeout(5000) });
  if (!answer.ok) return undefined;
  const tags = (await answer.json()) as Array<{ name?: unknown }>;
  return newestEngineTag(tags.flatMap((tag) => (typeof tag.name === "string" ? [tag.name] : [])));
};

export const update = (io: CliIo): Promise<void> =>
  new Promise((resolve, reject) => {
    io.out("Updating Unframed…");
    execFile("sh", ["-c", `curl -fsSL ${INSTALL_URL} | sh -s -- --update`], { timeout: 10 * 60_000 }, (error, stdout, stderr) => {
      if (stdout) io.out(String(stdout).trim());
      if (error) reject(new Error(String(stderr).trim() || "The update did not finish."));
      else resolve();
    });
  });
