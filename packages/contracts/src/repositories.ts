import * as Schema from "effect/Schema";
import * as Rpc from "effect/unstable/rpc/Rpc";
import { UnframedError } from "./errors.ts";

export const PROJECT_KINDS = ["whiteboard", "repository"] as const;
export const ProjectKind = Schema.Literals(PROJECT_KINDS);
export type ProjectKind = typeof ProjectKind.Type;

export const RepositoryStatus = Schema.Literals(["setting-up", "ready", "missing"]);
export type RepositoryStatus = typeof RepositoryStatus.Type;

export const StoredRepositoryStatus = Schema.Literals(["setting-up", "ready"]);
export type StoredRepositoryStatus = typeof StoredRepositoryStatus.Type;

export const PortMode = Schema.Union([
  Schema.Struct({ mode: Schema.Literal("free") }),
  Schema.Struct({ mode: Schema.Literal("single"), port: Schema.Number }),
]);
export type PortMode = typeof PortMode.Type;

export const PackageManager = Schema.Literals(["npm", "pnpm", "yarn", "bun"]);
export type PackageManager = typeof PackageManager.Type;

export const RepositorySetup = Schema.Struct({
  setupCommand: Schema.String,
  runCommand: Schema.String,
  packageManager: PackageManager,
  portMode: PortMode,
  files: Schema.Array(Schema.String),
  mocks: Schema.Array(Schema.String),
  warnings: Schema.Array(Schema.String),
});
export type RepositorySetup = typeof RepositorySetup.Type;

export const Repository = Schema.Struct({
  root: Schema.String,
  gitCommonDir: Schema.String,
  baseBranch: Schema.String,
  status: RepositoryStatus,
  setup: Schema.NullOr(RepositorySetup),
  addedAt: Schema.String,
  setupChat: Schema.NullOr(Schema.String),
});
export type Repository = typeof Repository.Type;

export const INSTANCE_STATES = ["creating", "installing", "starting", "live", "stopped", "failed", "removed"] as const;
export const InstanceState = Schema.Literals(INSTANCE_STATES);
export type InstanceState = typeof InstanceState.Type;

export const Instance = Schema.Struct({
  id: Schema.String,
  repository: Schema.String,
  branch: Schema.String,
  baseRef: Schema.String,
  worktree: Schema.String,
  state: InstanceState,
  proxyPort: Schema.NullOr(Schema.Number),
  upstreamPort: Schema.NullOr(Schema.Number),
  error: Schema.NullOr(Schema.String),
  log: Schema.String,
  changes: Schema.Number,
});
export type Instance = typeof Instance.Type;

export const RepositoriesPickFolder = Rpc.make("repositories.pickFolder", {
  success: Schema.Struct({ path: Schema.String }),
  error: UnframedError,
});

export const RepositoriesAdd = Rpc.make("repositories.add", {
  payload: Schema.Struct({ path: Schema.String, name: Schema.optionalKey(Schema.String) }),
  success: Schema.Struct({ name: Schema.String, repository: Repository, uncommitted: Schema.Boolean, instance: Instance }),
  error: UnframedError,
});

const InstanceRef = Schema.Struct({ project: Schema.String, id: Schema.String });

export const InstancesCreate = Rpc.make("instances.create", {
  payload: Schema.Struct({ project: Schema.String, base: Schema.optionalKey(Schema.String), branch: Schema.optionalKey(Schema.String) }),
  success: Instance,
  error: UnframedError,
});

export const InstancesRemove = Rpc.make("instances.remove", {
  payload: Schema.Struct({ project: Schema.String, id: Schema.String, force: Schema.optionalKey(Schema.Boolean), deleteBranch: Schema.optionalKey(Schema.Boolean) }),
  success: Instance,
  error: UnframedError,
});

export const InstancesList = Rpc.make("instances.list", {
  payload: Schema.Struct({ project: Schema.String }),
  success: Schema.Struct({ instances: Schema.Array(Instance) }),
  error: UnframedError,
});

export const InstancesStatus = Rpc.make("instances.status", { payload: InstanceRef, success: Instance, error: UnframedError });

export const InstancesStart = Rpc.make("instances.start", { payload: InstanceRef, success: Instance, error: UnframedError });

export const InstancesStop = Rpc.make("instances.stop", { payload: InstanceRef, success: Instance, error: UnframedError });

export const InstancesDemand = Rpc.make("instances.demand", {
  payload: Schema.Struct({ project: Schema.String, client: Schema.String, ids: Schema.Array(Schema.String) }),
  success: Schema.Struct({ instances: Schema.Array(Instance) }),
  error: UnframedError,
});

export const InstancesSubscribe = Rpc.make("instances.subscribe", {
  payload: Schema.Struct({ project: Schema.String }),
  success: Instance,
  error: UnframedError,
  stream: true,
});

export const RepositoriesRead = Rpc.make("repositories.read", {
  payload: Schema.Struct({ project: Schema.String }),
  success: Schema.Struct({ repository: Schema.NullOr(Repository) }),
  error: UnframedError,
});

export const RepositoriesLocate = Rpc.make("repositories.locate", {
  payload: Schema.Struct({ project: Schema.String, path: Schema.String }),
  success: Schema.Struct({ repository: Repository }),
  error: UnframedError,
});

export const RepositoriesSetup = Rpc.make("repositories.setup", {
  payload: Schema.Struct({ project: Schema.String }),
  success: Schema.Struct({ chatId: Schema.NullOr(Schema.String) }),
  error: UnframedError,
});

export const RepositoriesConfirmLogin = Rpc.make("repositories.confirmLogin", {
  payload: Schema.Struct({ project: Schema.String }),
  success: Schema.Struct({ waiting: Schema.Boolean }),
  error: UnframedError,
});

export const RepositoriesSetupVerdict = Rpc.make("repositories.setupVerdict", {
  payload: Schema.Struct({ project: Schema.String, accepted: Schema.Boolean, note: Schema.optionalKey(Schema.String) }),
  success: Schema.Struct({ repository: Repository }),
  error: UnframedError,
});

export const ScreensStateToken = Rpc.make("screens.stateToken", {
  payload: Schema.Struct({ project: Schema.String, instance: Schema.String, steps: Schema.Array(Schema.Unknown), mocks: Schema.Array(Schema.Unknown) }),
  success: Schema.Struct({ token: Schema.NullOr(Schema.String) }),
  error: UnframedError,
});

export const ScreenCapturePart = Schema.Struct({ url: Schema.String, type: Schema.String, data: Schema.NullOr(Schema.String) });
export type ScreenCapturePart = typeof ScreenCapturePart.Type;

export const ScreensCapture = Rpc.make("screens.capture", {
  payload: Schema.Struct({ project: Schema.String, shape: Schema.String, w: Schema.Number, h: Schema.Number, html: Schema.String, parts: Schema.Array(ScreenCapturePart) }),
  success: Schema.Struct({ key: Schema.NullOr(Schema.String) }),
  error: UnframedError,
});

export const ScreensKeepState = Rpc.make("screens.keepState", {
  payload: Schema.Struct({ project: Schema.String, state: Schema.Unknown }),
  success: Schema.Struct({ id: Schema.String }),
  error: UnframedError,
});

export const DiffFile = Schema.Struct({ path: Schema.String, additions: Schema.Number, deletions: Schema.Number, binary: Schema.Boolean });
export type DiffFile = typeof DiffFile.Type;

export const InstanceDiff = Schema.Struct({
  base: Schema.String,
  baseRef: Schema.String,
  files: Schema.Array(DiffFile),
  patch: Schema.String,
  truncated: Schema.Boolean,
});
export type InstanceDiff = typeof InstanceDiff.Type;

export const InstancesDiff = Rpc.make("instances.diff", { payload: InstanceRef, success: InstanceDiff, error: UnframedError });

export const InstancePatch = Schema.Struct({ base: Schema.String, files: Schema.Array(DiffFile), patch: Schema.String });
export type InstancePatch = typeof InstancePatch.Type;

export const InstancesPatch = Rpc.make("instances.patch", { payload: InstanceRef, success: InstancePatch, error: UnframedError });

export const ScreensShowStates = Rpc.make("screens.showStates", {
  payload: Schema.Struct({ project: Schema.String, shape: Schema.String }),
  success: Schema.Struct({ placed: Schema.Number, cases: Schema.Number, route: Schema.String }),
  error: UnframedError,
});

export const GIT_ACTIONS = ["commit", "commit_push", "commit_push_pr"] as const;
export const GitAction = Schema.Literals(GIT_ACTIONS);
export type GitAction = typeof GitAction.Type;

export const GitActionResult = Schema.Struct({
  action: GitAction,
  commit: Schema.NullOr(Schema.Struct({ sha: Schema.String, subject: Schema.String })),
  push: Schema.NullOr(Schema.Struct({ remote: Schema.String, branch: Schema.String })),
  pr: Schema.NullOr(Schema.Struct({ number: Schema.Number, url: Schema.String, title: Schema.String, existing: Schema.Boolean })),
});
export type GitActionResult = typeof GitActionResult.Type;

export const InstancesGitAction = Rpc.make("instances.gitAction", {
  payload: Schema.Struct({ project: Schema.String, id: Schema.String, action: GitAction }),
  success: GitActionResult,
  error: UnframedError,
});

export const InstancesBranches = Rpc.make("instances.branches", {
  payload: Schema.Struct({ project: Schema.String }),
  success: Schema.Struct({ branches: Schema.Array(Schema.String), current: Schema.String }),
  error: UnframedError,
});

export const ScreenSnapshot = Schema.Struct({ shape: Schema.String, w: Schema.Number, h: Schema.Number, at: Schema.Number });
export type ScreenSnapshot = typeof ScreenSnapshot.Type;

export const ScreensSnapshots = Rpc.make("screens.snapshots", {
  payload: Schema.Struct({ project: Schema.String }),
  success: ScreenSnapshot,
  error: UnframedError,
  stream: true,
});

export const ScreenCva = Schema.Struct({
  name: Schema.String,
  variants: Schema.Array(Schema.Struct({ name: Schema.String, options: Schema.Array(Schema.String), default: Schema.NullOr(Schema.String) })),
});
export type ScreenCva = typeof ScreenCva.Type;

export const ScreenJsx = Schema.Struct({
  file: Schema.String,
  line: Schema.Number,
  col: Schema.Number,
  endLine: Schema.Number,
  endCol: Schema.Number,
  tag: Schema.String,
  span: Schema.String,
  className: Schema.NullOr(Schema.String),
  classLiteral: Schema.Boolean,
  component: Schema.NullOr(Schema.String),
  cva: Schema.Array(ScreenCva),
});
export type ScreenJsx = typeof ScreenJsx.Type;

export const ScreensInspect = Rpc.make("screens.inspect", {
  payload: Schema.Struct({ project: Schema.String, instance: Schema.String, file: Schema.String, line: Schema.Number, col: Schema.Number, tag: Schema.optionalKey(Schema.String) }),
  success: ScreenJsx,
  error: UnframedError,
});

export const ScreenWriteKind = Schema.Literals(["class", "text", "attr", "style", "reorder", "duplicate", "delete", "wrap", "hide", "props"]);
export type ScreenWriteKind = typeof ScreenWriteKind.Type;

export const ScreenWrite = Schema.Struct({
  id: Schema.String,
  kind: ScreenWriteKind,
  property: Schema.String,
  before: Schema.NullOr(Schema.String),
  after: Schema.NullOr(Schema.String),
  file: Schema.String,
  line: Schema.Number,
  col: Schema.Number,
  tag: Schema.optionalKey(Schema.String),
  move: Schema.optionalKey(Schema.Struct({ from: Schema.Number, to: Schema.Number, count: Schema.Number })),
});
export type ScreenWrite = typeof ScreenWrite.Type;

export const ScreenWriteResult = Schema.Struct({
  id: Schema.String,
  written: Schema.Boolean,
  reason: Schema.NullOr(Schema.String),
  file: Schema.NullOr(Schema.String),
  line: Schema.NullOr(Schema.Number),
});
export type ScreenWriteResult = typeof ScreenWriteResult.Type;

export const ScreensApply = Rpc.make("screens.apply", {
  payload: Schema.Struct({ project: Schema.String, instance: Schema.String, changes: Schema.Array(ScreenWrite) }),
  success: Schema.Struct({ apply: Schema.String, results: Schema.Array(ScreenWriteResult) }),
  error: UnframedError,
});

export const ScreensRevert = Rpc.make("screens.revert", {
  payload: Schema.Struct({ project: Schema.String, apply: Schema.String }),
  success: Schema.Struct({ reverted: Schema.Number, kept: Schema.Array(Schema.String) }),
  error: UnframedError,
});

export const DESIGN_TOKEN_CATEGORIES = ["color", "spacing", "size", "radius", "font-size", "line-height", "tracking", "font-family", "font-weight", "shadow", "opacity", "other"] as const;
export const DesignTokenCategory = Schema.Literals(DESIGN_TOKEN_CATEGORIES);
export type DesignTokenCategory = typeof DesignTokenCategory.Type;

export const DesignTokenOrigin = Schema.Literals(["framework", "theme", "custom"]);
export type DesignTokenOrigin = typeof DesignTokenOrigin.Type;

export const ScaleToken = Schema.Struct({
  name: Schema.String,
  variable: Schema.NullOr(Schema.String),
  category: DesignTokenCategory,
  origin: DesignTokenOrigin,
  value: Schema.String,
  resolved: Schema.String,
  px: Schema.NullOr(Schema.Number),
  step: Schema.NullOr(Schema.String),
  chain: Schema.Array(Schema.String),
  group: Schema.String,
  file: Schema.NullOr(Schema.String),
  line: Schema.NullOr(Schema.Number),
  hex: Schema.NullOr(Schema.String),
  lineHeight: Schema.NullOr(Schema.String),
  layers: Schema.NullOr(Schema.Number),
  blur: Schema.NullOr(Schema.Number),
});
export type ScaleToken = typeof ScaleToken.Type;

export const TokenGroup = Schema.Struct({ name: Schema.String, count: Schema.Number, tokens: Schema.Array(Schema.String) });
export type TokenGroup = typeof TokenGroup.Type;

export const TokenScale = Schema.Struct({
  colors: Schema.Array(ScaleToken),
  colorGroups: Schema.Array(TokenGroup),
  spacing: Schema.Array(ScaleToken),
  sizes: Schema.Array(ScaleToken),
  radii: Schema.Array(ScaleToken),
  fontSizes: Schema.Array(ScaleToken),
  lineHeights: Schema.Array(ScaleToken),
  tracking: Schema.Array(ScaleToken),
  families: Schema.Array(ScaleToken),
  weights: Schema.Array(ScaleToken),
  shadows: Schema.Array(ScaleToken),
  other: Schema.Array(ScaleToken),
});
export type TokenScale = typeof TokenScale.Type;

export const ScreensTokens = Rpc.make("screens.tokens", {
  payload: Schema.Struct({ project: Schema.String, instance: Schema.String }),
  success: Schema.Struct({ revision: Schema.String, scale: TokenScale }),
  error: UnframedError,
});
