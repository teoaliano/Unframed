import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { ACTIVITY_FILE, ACTIVITY_ROTATED_FILE, activityLine, matchesActivity, parseSince } from "../packages/domain/src/activity.ts";

const USAGE = `Usage: pnpm activity [N] [--project <slug>] [--kind <kind or prefix>] [--since <30s|10m|2h|1d>] [--dir <data or logs folder>] [--json]

Prints the last N events (200 by default) of the dev app's activity log, oldest first.
The log is ~/Library/Application Support/Unframed Dev/logs/activity.jsonl, or the logs
folder under --dir or UNFRAMED_DATA_DIR.`;

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    project: { type: "string" },
    kind: { type: "string" },
    since: { type: "string" },
    dir: { type: "string" },
    json: { type: "boolean", default: false },
    help: { type: "boolean", short: "h", default: false },
  },
});

if (values.help) {
  console.log(USAGE);
  process.exit(0);
}

const fail = (message: string): never => {
  console.error(`${message}\n\n${USAGE}`);
  process.exit(1);
};

const count = positionals[0] === undefined ? 200 : Number(positionals[0]);
if (!Number.isInteger(count) || count <= 0) fail(`N has to be a whole number above 0, not "${positionals[0]}".`);
const sinceMs = values.since === undefined ? undefined : (parseSince(values.since) ?? fail(`--since takes a number and s, m, h or d, like 10m, not "${values.since}".`));

const logsFolder = (): string => {
  const base = values.dir ?? process.env.UNFRAMED_DATA_DIR;
  if (base === undefined) return join(homedir(), "Library", "Application Support", "Unframed Dev", "logs");
  return existsSync(join(base, ACTIVITY_FILE)) || existsSync(join(base, ACTIVITY_ROTATED_FILE)) ? base : join(base, "logs");
};

const folder = logsFolder();
const files = [ACTIVITY_ROTATED_FILE, ACTIVITY_FILE].map((name) => join(folder, name)).filter((path) => existsSync(path));
if (files.length === 0) fail(`No activity log in ${folder}. The dev app writes one once the activity-log flag is on (pnpm dev:app turns every flag on).`);

const now = Date.now();
const events: Record<string, unknown>[] = [];
for (const file of files) {
  for (const line of readFileSync(file, "utf8").split("\n")) {
    if (line.trim() === "") continue;
    try {
      const event = JSON.parse(line) as Record<string, unknown>;
      if (matchesActivity(event, { project: values.project, kind: values.kind, sinceMs, now })) events.push(event);
    } catch {}
  }
}

for (const event of events.slice(-count)) console.log(values.json ? JSON.stringify(event) : activityLine(event));
