import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { acceptTestOrigin, OUTSIDE_TURN_IDLE_MS, PROVIDER_KEYS, readFeatures, type Features, type ProviderId } from "@unframed/domain";
import { agentConnectionsFilePath, discoveryFilePath, envFilePath, ipadDevicesFilePath, ipadDirPath, preferencesFilePath, resolveDataDir } from "./paths.ts";

const positiveInt = (value: string | undefined): number | undefined => {
  if (value === undefined || value.trim() === "") return undefined;
  const parsed = Number(value);
  return Number.isInteger(parsed) && parsed > 0 ? parsed : undefined;
};

const shimEntryPath = (): string => {
  const here = fileURLToPath(import.meta.url);
  return here.endsWith(".js") ? join(dirname(here), "mcp.js") : join(dirname(here), "mcpShim.ts");
};

/** `UNFRAMED_TEST_RENDERER` (spec 01's table): stands in for the motion renderer and the Chrome search. */
export type TestRenderer = "ok" | "fail" | "no-chrome";

/**
 * What the process was started with: the install layout, the hosting variables and the
 * test-only variables. All of it comes from the process environment, never from `.env`.
 */
export interface EngineConfig {
  readonly installRoot: string;
  readonly dataDir: string;
  readonly envPath: string;
  readonly preferencesPath: string;
  readonly agentConnectionsPath: string;
  readonly discoveryPath: string;
  readonly ipadDir: string;
  readonly ipadDevicesPath: string;
  /** How long an outside turn stays open after its last call: two minutes, or `UNFRAMED_TEST_OUTSIDE_TURN_IDLE_MS` (spec 14). */
  readonly outsideTurnIdleMs: number;
  /** The stdio shim the outside setups run: beside `main.ts` in a clone, beside the bundle's `index.js` when published. */
  readonly shimPath: string;
  /** Whether Electron runs the engine as Node, so the shim needs `ELECTRON_RUN_AS_NODE` too (spec 14). */
  readonly runAsNode: boolean;
  /** `UNFRAMED_CLIENT_DIST`, resolved. Also the marker that the engine is hosted. */
  readonly clientDist: string | undefined;
  /** Every OpenRouter URL the engine builds starts with this. */
  readonly openRouterOrigin: string;
  readonly elevenLabsOrigin: string;
  readonly vercelOrigin: string;
  readonly vercelLookupMs: number;
  readonly oauthBounce: string | undefined;
  readonly chromePath: string | undefined;
  readonly agentDebug: boolean;
  /** `UNFRAMED_TEST_NATIVE_LOG`: record native commands here instead of spawning them. */
  readonly nativeLogPath: string | undefined;
  /** `UNFRAMED_TEST_PICK_FOLDER`, only meaningful with the native log. */
  readonly pickFolderAnswer: string | undefined;
  /** `UNFRAMED_TEST_SHUTDOWN_HOOK_MS`: one extra shutdown hook that takes this long. */
  readonly testShutdownHookMs: number | undefined;
  readonly testReadyDelayMs: number | undefined;
  /** `UNFRAMED_TEST_MIGRATION`: SQL run as one extra migration at the end of the list. */
  readonly testMigrationSql: string | undefined;
  /** `UNFRAMED_TEST_CANVAS=1`: the testCanvas.* RPC methods answer instead of refusing. */
  readonly testCanvasRpc: boolean;
  /** `UNFRAMED_TEST_TUNNEL`: `loopback` serves shares on the share server itself, `never` fails every probe at once. */
  readonly testTunnel: "loopback" | "never" | undefined;
  /** `UNFRAMED_TEST_SWEEP_MS`: the render sweep's interval, in place of 30 s. */
  readonly testSweepMs: number | undefined;
  /** `UNFRAMED_TEST_SHARE_TTL_MS`: the share link TTL, in place of 30 min. */
  readonly testShareTtlMs: number | undefined;
  /** `UNFRAMED_TEST_AGENT_SCRIPT`: a script file or folder; every chat runs on the scripted adapter. */
  readonly testAgentScript: string | undefined;
  /** `UNFRAMED_TEST_AGENT_IDLE_MS`: the agent session idle close, in place of 10 min. */
  readonly testAgentIdleMs: number | undefined;
  readonly testRoomIdleMs: number | undefined;
  /** `UNFRAMED_TEST_UPLOAD_URL_TTL_MS`: an attachment upload URL's lifetime, in place of 10 min. */
  readonly testUploadUrlTtlMs: number | undefined;
  /** `UNFRAMED_TEST_RENDERER`: `ok`, `fail` or `no-chrome` stand in for the motion renderer and the Chrome search. */
  readonly testRenderer: TestRenderer | undefined;
  readonly testIpadName: string | undefined;
  readonly testInstanceIdleMs: number | undefined;
  readonly testInstanceSampleMs: number | undefined;
  readonly testInstanceBudgetBytes: number | undefined;
  readonly testInstanceMovedSettleMs: number | undefined;
  readonly testInstanceStartTimeoutMs: number | undefined;
  readonly activityDir: string;
  readonly testActivityBytes: number | undefined;
  readonly githubApi: string;
  readonly features: Features;
  readonly platform: NodeJS.Platform;
}

const LONGEST_TIMER_MS = 2_147_483_647;

const nonEmpty = (value: string | undefined): string | undefined => {
  const trimmed = value?.trim();
  return trimmed ? trimmed : undefined;
};

export const loadConfig = (
  env: NodeJS.ProcessEnv,
  installRoot: string,
  platform: NodeJS.Platform,
): { config: EngineConfig; warnings: string[] } => {
  const warnings: string[] = [];
  const dataDir = resolveDataDir(env, installRoot);
  const clientDist = nonEmpty(env.UNFRAMED_CLIENT_DIST);
  const origins = {} as Record<ProviderId, string>;
  for (const provider of PROVIDER_KEYS) {
    const testOrigin = nonEmpty(env[provider.testOriginVariable]);
    const accepted = testOrigin === undefined ? undefined : acceptTestOrigin(testOrigin);
    if (testOrigin !== undefined && accepted === undefined) warnings.push(`test origin ignored: ${testOrigin} is not a loopback origin`);
    origins[provider.id] = accepted ?? provider.origin;
  }
  const nativeLogPath = nonEmpty(env.UNFRAMED_TEST_NATIVE_LOG);
  const shutdownHook = nonEmpty(env.UNFRAMED_TEST_SHUTDOWN_HOOK_MS);
  const tunnel = nonEmpty(env.UNFRAMED_TEST_TUNNEL);
  const renderer = nonEmpty(env.UNFRAMED_TEST_RENDERER);
  const wholeMs = (value: string | undefined) => (value !== undefined && /^\d+$/.test(value) && Number(value) > 0 && Number(value) <= LONGEST_TIMER_MS ? Number(value) : undefined);
  return {
    config: {
      installRoot,
      dataDir,
      envPath: envFilePath(dataDir),
      preferencesPath: preferencesFilePath(dataDir),
      agentConnectionsPath: agentConnectionsFilePath(dataDir),
      discoveryPath: discoveryFilePath(dataDir),
      ipadDir: ipadDirPath(dataDir),
      ipadDevicesPath: ipadDevicesFilePath(dataDir),
      shimPath: shimEntryPath(),
      outsideTurnIdleMs: positiveInt(env.UNFRAMED_TEST_OUTSIDE_TURN_IDLE_MS) ?? OUTSIDE_TURN_IDLE_MS,
      runAsNode: env.ELECTRON_RUN_AS_NODE === "1",
      clientDist: clientDist === undefined ? undefined : resolve(clientDist),
      openRouterOrigin: origins.openrouter,
      elevenLabsOrigin: origins.elevenlabs,
      vercelOrigin: origins.vercel,
      vercelLookupMs: wholeMs(nonEmpty(env.UNFRAMED_TEST_VERCEL_LOOKUP_MS)) ?? 1500,
      oauthBounce: nonEmpty(env.UNFRAMED_OAUTH_BOUNCE),
      chromePath: nonEmpty(env.UNFRAMED_CHROME_PATH),
      agentDebug: nonEmpty(env.UNFRAMED_AGENT_DEBUG) !== undefined,
      nativeLogPath: nativeLogPath === undefined ? undefined : resolve(nativeLogPath),
      pickFolderAnswer: nativeLogPath === undefined ? undefined : env.UNFRAMED_TEST_PICK_FOLDER,
      testShutdownHookMs: shutdownHook !== undefined && /^\d+$/.test(shutdownHook) ? Number(shutdownHook) : undefined,
      testReadyDelayMs: wholeMs(nonEmpty(env.UNFRAMED_TEST_READY_DELAY_MS)),
      testMigrationSql: nonEmpty(env.UNFRAMED_TEST_MIGRATION),
      testCanvasRpc: nonEmpty(env.UNFRAMED_TEST_CANVAS) === "1",
      testTunnel: tunnel === "loopback" || tunnel === "never" ? tunnel : undefined,
      testSweepMs: wholeMs(nonEmpty(env.UNFRAMED_TEST_SWEEP_MS)),
      testShareTtlMs: wholeMs(nonEmpty(env.UNFRAMED_TEST_SHARE_TTL_MS)),
      testAgentScript: nonEmpty(env.UNFRAMED_TEST_AGENT_SCRIPT) === undefined ? undefined : resolve(nonEmpty(env.UNFRAMED_TEST_AGENT_SCRIPT)!),
      testAgentIdleMs: wholeMs(nonEmpty(env.UNFRAMED_TEST_AGENT_IDLE_MS)),
      testRoomIdleMs: wholeMs(nonEmpty(env.UNFRAMED_TEST_ROOM_IDLE_MS)),
      testUploadUrlTtlMs: wholeMs(nonEmpty(env.UNFRAMED_TEST_UPLOAD_URL_TTL_MS)),
      testRenderer: renderer === "ok" || renderer === "fail" || renderer === "no-chrome" ? renderer : undefined,
      testIpadName: nonEmpty(env.UNFRAMED_TEST_IPAD)?.toLowerCase(),
      testInstanceIdleMs: wholeMs(nonEmpty(env.UNFRAMED_TEST_INSTANCE_IDLE_MS)),
      testInstanceSampleMs: wholeMs(nonEmpty(env.UNFRAMED_TEST_INSTANCE_SAMPLE_MS)),
      testInstanceBudgetBytes: wholeMs(nonEmpty(env.UNFRAMED_TEST_INSTANCE_BUDGET_BYTES)),
      testInstanceMovedSettleMs: wholeMs(nonEmpty(env.UNFRAMED_TEST_INSTANCE_MOVED_SETTLE_MS)),
      testInstanceStartTimeoutMs: wholeMs(nonEmpty(env.UNFRAMED_TEST_INSTANCE_START_TIMEOUT_MS)),
      activityDir: join(dataDir, "logs"),
      testActivityBytes: wholeMs(nonEmpty(env.UNFRAMED_TEST_ACTIVITY_BYTES)),
      githubApi: acceptTestOrigin(nonEmpty(env.UNFRAMED_TEST_GITHUB_API) ?? "") ?? "https://api.github.com",
      features: readFeatures(env.UNFRAMED_FEATURES),
      platform,
    },
    warnings,
  };
};
