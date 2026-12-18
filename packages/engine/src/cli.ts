import { execFile } from "node:child_process";
import { homedir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline/promises";
import { ENGINE_VERSION } from "./agent/version.ts";
import { devices, pair, setup, status, type CliIo } from "./cli/commands.ts";
import { EngineCallError } from "./cli/engineCall.ts";
import { latestEngineVersion, update } from "./cli/update.ts";

const USAGE = [
  "unframed setup     save your OpenRouter key and check Claude, Codex and Tailscale",
  "unframed pair      show a code that pairs an iPhone or iPad",
  "unframed devices   list paired devices (unframed devices remove <id> removes one)",
  "unframed status    version, address, sign-in and paired devices",
  "unframed update    install the newest version and restart",
].join("\n");

const dataDir = process.env.UNFRAMED_DATA_DIR?.trim() || join(homedir(), ".local", "share", "unframed");

const io: CliIo = {
  out: (line) => process.stdout.write(`${line}\n`),
  ask: async (question) => {
    const prompt = createInterface({ input: process.stdin, output: process.stdout, terminal: process.stdin.isTTY === true });
    try {
      return await prompt.question(question);
    } finally {
      prompt.close();
    }
  },
  run: (command, args) =>
    new Promise((resolve) =>
      execFile(command, [...args], { timeout: 10_000 }, (error, stdout, stderr) => resolve({ ok: error === null, stdout: String(stdout), stderr: String(stderr) })),
    ),
  latestVersion: () => (process.env.UNFRAMED_TEST_LATEST_VERSION !== undefined ? Promise.resolve(process.env.UNFRAMED_TEST_LATEST_VERSION || undefined) : latestEngineVersion()),
  version: ENGINE_VERSION,
};

const [command, ...args] = process.argv.slice(2);

try {
  switch (command) {
    case "setup":
      await setup(dataDir, io);
      break;
    case "pair":
      await pair(dataDir, io);
      break;
    case "devices":
      await devices(dataDir, io, args);
      break;
    case "status":
      await status(dataDir, io);
      break;
    case "update":
      await update(io);
      break;
    default:
      io.out(USAGE);
      process.exitCode = command === undefined || command === "help" ? 0 : 1;
  }
} catch (error) {
  process.stderr.write(`${error instanceof EngineCallError || error instanceof Error ? error.message : String(error)}\n`);
  process.exitCode = 1;
}
