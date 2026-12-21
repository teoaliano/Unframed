import * as Schema from "effect/Schema";
import * as Rpc from "effect/unstable/rpc/Rpc";
import * as RpcGroup from "effect/unstable/rpc/RpcGroup";
import { UnframedError } from "./errors.ts";
import { ImagePricingAnswer, ImageRunRequest, ModelsListAnswer, ModelsListRequest, ResultRecipe, RunEvent, RunStarted } from "./generation.ts";
import { Health, Settings, SettingsPatch } from "./settings.ts";
import { VideoForget, VideoPoll, VideoStart } from "./video.ts";
import { OAuthCancel, OAuthPending, OAuthStart, OAuthStatus, ProjectsDelete, ProjectsRename, SettingsRemoveKey } from "./openRouterKey.ts";
import { RunText, TextComplete } from "./text.ts";
import { ChainRun, FlowSave, NodeRemoveVersion, NodeRenders, NodeRun, NodeUseVersion } from "./nodes.ts";
import { ElevenLabsStatusRpc, RunAudio, SettingsRemoveElevenLabsKey, VoicesList } from "./audio.ts";
import { SettingsRemoveVercelKey, VercelStatusRpc } from "./vercel.ts";
import { LibraryCopyFiles, LibraryDelete, LibraryList, LibrarySave } from "./library.ts";
import {
  ClientChatCommand,
  CreateUploadUrlAnswer,
  CreateUploadUrlInput,
  FullThreadDiffInput,
  ProviderStatuses,
  SearchThreadsAnswer,
  SearchThreadsInput,
  ShellStreamItem,
  ThreadStreamItem,
  TurnDiff,
  TurnDiffInput,
} from "./agent.ts";
import { ArtifactFileChanges, ArtifactOpenLive, ArtifactSnapshots, ComponentCopy, ComponentPinsSubscribe, ComponentUpdates, MotionRenderStart, MotionRenderStatus, MotionTimelineRpc, MotionUpload } from "./artifacts.ts";
import { KitDefinition, KitExportFile, KitUsage } from "./kits.ts";
import { KitSaveToLibrary, KitUpdateInLibrary } from "./library.ts";
import { LegacyImportMarkSeen, LegacyImportReport, LegacyImportRetry, LegacyImportStatus } from "./legacy.ts";
import { AgentConnectionsCreate, AgentConnectionsCreateAnswer, AgentConnectionsListAnswer, AgentConnectionsRevoke, AgentConnectionsSetSpendLimit } from "./agentConnections.ts";
import { ActivityRecord } from "./activity.ts";
import { SelectionApply, SelectionReport, SelectionSnapshotResult, SelectionSubscribe } from "./selection.ts";
import { IpadDevicesAnswer, IpadExportProfileAnswer, IpadPairStartAnswer, IpadRevoke, IpadSetAvailability, IpadStatus } from "./ipad.ts";
import { NativeDevicesAnswer, NativeItemsAnswer, NativeItemsRequest, NativePairStartAnswer, NativeApplyDialsTextAnswer, NativeApplyDialsTextRequest, NativePreviewBaseAnswer, NativePreviewBaseRequest, NativeRevoke, NativeSetDials, NativeStatus } from "./native.ts";
import { ArtifactApplyDials, ArtifactEdit, ArtifactImages, ArtifactPrepareEdit, ArtifactSourceTree } from "./elementEdits.ts";
import {
  InstancesBranches,
  InstancesDiff,
  InstancesPatch,
  InstancesCheckpointChanges,
  InstancesRollBack,
  InstancesRecordStart,
  InstancesRecordStop,
  ScreensShowStates,
  InstancesGitAction,
  InstancesCreate,
  InstancesDemand,
  InstancesList,
  InstancesPrestart,
  InstancesRemove,
  InstancesStart,
  InstancesStatus,
  InstancesStop,
  InstancesSubscribe,
  ProjectKind,
  RepositoriesAdd,
  RepositoriesPickFolder,
  RepositoriesRead,
  RepositoriesLocate,
  RepositoriesDismissWarning,
  RepositoriesSetup,
  RepositoriesConfirmLogin,
  RepositoriesSetupVerdict,
  ScreensCapture,
  ScreensPictureLost,
  ScreensPictureLostChanges,
  ScreensStateToken,
  InstancesScreenPort,
} from "./repositories.ts";

const Empty = Schema.Struct({});

export const AgentConnectionsList = Rpc.make("agentConnections.list", {
  success: AgentConnectionsListAnswer,
  error: UnframedError,
});

export const AgentConnectionsCreateRpc = Rpc.make("agentConnections.create", {
  payload: AgentConnectionsCreate,
  success: AgentConnectionsCreateAnswer,
  error: UnframedError,
});

export const AgentConnectionsSetSpendLimitRpc = Rpc.make("agentConnections.setSpendLimit", {
  payload: AgentConnectionsSetSpendLimit,
  success: Empty,
  error: UnframedError,
});

export const AgentConnectionsRevokeRpc = Rpc.make("agentConnections.revoke", {
  payload: AgentConnectionsRevoke,
  success: Empty,
  error: UnframedError,
});

export const ActivityRecordRpc = Rpc.make("activity.record", {
  payload: ActivityRecord,
  success: Empty,
  error: UnframedError,
});

export const SelectionReportRpc = Rpc.make("selection.report", {
  payload: SelectionReport,
  success: Empty,
  error: UnframedError,
});

export const SelectionSnapshotResultRpc = Rpc.make("selection.snapshotResult", {
  payload: SelectionSnapshotResult,
  success: Empty,
  error: UnframedError,
});

export const SelectionSubscribeRpc = Rpc.make("selection.subscribe", {
  payload: SelectionSubscribe,
  success: SelectionApply,
  error: UnframedError,
  stream: true,
});

export const ServerHealth = Rpc.make("server.health", {
  success: Health,
  error: UnframedError,
});

export const IpadStatusRpc = Rpc.make("ipad.status", {
  success: IpadStatus,
  error: UnframedError,
});

export const IpadSetAvailabilityRpc = Rpc.make("ipad.setAvailability", {
  payload: IpadSetAvailability,
  success: Empty,
  error: UnframedError,
});

export const IpadPairStartRpc = Rpc.make("ipad.pairStart", {
  success: IpadPairStartAnswer,
  error: UnframedError,
});

export const IpadDevicesRpc = Rpc.make("ipad.devices", {
  success: IpadDevicesAnswer,
  error: UnframedError,
});

export const IpadRevokeRpc = Rpc.make("ipad.revoke", {
  payload: IpadRevoke,
  success: Empty,
  error: UnframedError,
});

export const IpadExportProfileRpc = Rpc.make("ipad.exportProfile", {
  success: IpadExportProfileAnswer,
  error: UnframedError,
});

export const NativeStatusRpc = Rpc.make("native.status", {
  success: NativeStatus,
  error: UnframedError,
});

export const NativePairStartRpc = Rpc.make("native.pairStart", {
  success: NativePairStartAnswer,
  error: UnframedError,
});

export const NativeDevicesRpc = Rpc.make("native.devices", {
  success: NativeDevicesAnswer,
  error: UnframedError,
});

export const NativeRevokeRpc = Rpc.make("native.revoke", {
  payload: NativeRevoke,
  success: Empty,
  error: UnframedError,
});

export const NativeItemsRpc = Rpc.make("native.items", {
  payload: NativeItemsRequest,
  success: NativeItemsAnswer,
  error: UnframedError,
  stream: true,
});

export const NativeSetDialsRpc = Rpc.make("native.setDials", {
  payload: NativeSetDials,
  success: Empty,
  error: UnframedError,
});

export const NativeApplyDialsTextRpc = Rpc.make("native.applyDialsText", {
  payload: NativeApplyDialsTextRequest,
  success: NativeApplyDialsTextAnswer,
  error: UnframedError,
});

export const NativePreviewBaseRpc = Rpc.make("native.previewBase", {
  payload: NativePreviewBaseRequest,
  success: NativePreviewBaseAnswer,
  error: UnframedError,
});

export const SettingsGet = Rpc.make("settings.get", {
  success: Settings,
  error: UnframedError,
});

export const SettingsUpdate = Rpc.make("settings.update", {
  payload: SettingsPatch,
  success: Settings,
  error: UnframedError,
});

export const SettingsSubscribe = Rpc.make("settings.subscribe", {
  success: Settings,
  error: UnframedError,
  stream: true,
});

export const SettingsPickFolder = Rpc.make("settings.pickFolder", {
  success: Schema.Struct({ path: Schema.String }),
  error: UnframedError,
});

export const ProjectsList = Rpc.make("projects.list", {
  success: Schema.Struct({ projects: Schema.Array(Schema.String), kinds: Schema.Record(Schema.String, ProjectKind) }),
  error: UnframedError,
});

export const StartKit = Schema.Struct({ presetId: Schema.String, revision: Schema.Number, definition: KitDefinition });
export type StartKit = typeof StartKit.Type;

export const ProjectsCreate = Rpc.make("projects.create", {
  payload: Schema.Struct({ name: Schema.String, kit: Schema.optionalKey(StartKit) }),
  success: Schema.Struct({ name: Schema.String }),
  error: UnframedError,
});

export const ProjectActivity = Schema.Struct({
  project: Schema.String,
  running: Schema.Number,
  needsYou: Schema.Number,
});
export type ProjectActivity = typeof ProjectActivity.Type;

export const ProjectsActivity = Rpc.make("projects.activity", {
  success: ProjectActivity,
  error: UnframedError,
  stream: true,
});

export const FilesReveal = Rpc.make("files.reveal", {
  payload: Schema.Struct({
    project: Schema.optionalKey(Schema.String),
    fileNames: Schema.Array(Schema.String),
  }),
  success: Schema.Struct({
    revealed: Schema.Union([Schema.Number, Schema.Literal("folder")]),
  }),
  error: UnframedError,
});

export const FilesPath = Rpc.make("files.path", {
  payload: Schema.Struct({ project: Schema.String, fileName: Schema.String }),
  success: Schema.Struct({ path: Schema.String }),
  error: UnframedError,
});

const PreferenceKeys = Schema.Struct({
  keys: Schema.optionalKey(Schema.Array(Schema.String)),
});

export const PreferencesGet = Rpc.make("preferences.get", {
  payload: PreferenceKeys,
  success: Schema.Struct({ values: Schema.Record(Schema.String, Schema.Unknown) }),
  error: UnframedError,
});

export const PreferencesSet = Rpc.make("preferences.set", {
  payload: Schema.Struct({ key: Schema.String, value: Schema.Unknown }),
  success: Empty,
  error: UnframedError,
});

export const PreferenceChange = Schema.Struct({ key: Schema.String, value: Schema.Unknown });
export type PreferenceChange = typeof PreferenceChange.Type;

export const PreferencesSubscribe = Rpc.make("preferences.subscribe", {
  payload: PreferenceKeys,
  success: PreferenceChange,
  error: UnframedError,
  stream: true,
});

export const FilesCopy = Rpc.make("files.copy", {
  payload: Schema.Struct({
    project: Schema.String,
    file: Schema.String,
    from: Schema.optionalKey(Schema.String),
  }),
  success: Schema.Struct({ file: Schema.String }),
  error: UnframedError,
});

export const CanvasChangePayload = Schema.Struct({
  put: Schema.Array(Schema.Unknown),
  remove: Schema.Array(Schema.String),
});

const CanvasOrigin = Schema.Struct({ kind: Schema.Literals(["server", "system"]), id: Schema.String });


export const TestCanvasRead = Rpc.make("testCanvas.read", {
  payload: Schema.Struct({ project: Schema.String }),
  success: Schema.Struct({ clock: Schema.Number, records: Schema.Array(Schema.Unknown) }),
  error: UnframedError,
});

export const TestCanvasApply = Rpc.make("testCanvas.apply", {
  payload: Schema.Struct({ project: Schema.String, change: CanvasChangePayload, origin: CanvasOrigin }),
  success: Schema.Struct({ clock: Schema.Number, inverse: CanvasChangePayload }),
  error: UnframedError,
});

export const TestCanvasChangedSince = Rpc.make("testCanvas.changedSince", {
  payload: Schema.Struct({ project: Schema.String, recordIds: Schema.Array(Schema.String), clock: Schema.Number }),
  success: Schema.Struct({ ids: Schema.Array(Schema.String) }),
  error: UnframedError,
});

export const ModelsList = Rpc.make("models.list", {
  payload: ModelsListRequest,
  success: ModelsListAnswer,
  error: UnframedError,
});

export const ModelsImagePricing = Rpc.make("models.imagePricing", {
  payload: Schema.Struct({ id: Schema.String }),
  success: ImagePricingAnswer,
  error: UnframedError,
});

export const RunImage = Rpc.make("run.image", {
  payload: ImageRunRequest,
  success: RunStarted,
  error: UnframedError,
});

export const RecipeRead = Rpc.make("recipe.read", {
  payload: Schema.Struct({ project: Schema.String, shapeId: Schema.String }),
  success: ResultRecipe,
  error: UnframedError,
});

export const RecipeCopy = Rpc.make("recipe.copy", {
  payload: Schema.Struct({ project: Schema.String, from: Schema.String, sidecar: Schema.String, file: Schema.String }),
  success: Schema.Struct({ sidecar: Schema.String }),
  error: UnframedError,
});

export const RunSubscribe = Rpc.make("run.subscribe", {
  payload: Schema.Struct({ project: Schema.String }),
  success: RunEvent,
  error: UnframedError,
  stream: true,
});

export const OrchestrationDispatchCommand = Rpc.make("orchestration.dispatchCommand", {
  payload: ClientChatCommand,
  success: Schema.Struct({ sequence: Schema.Number }),
  error: UnframedError,
});

export const OrchestrationSubscribeShell = Rpc.make("orchestration.subscribeShell", {
  payload: Schema.Struct({ projectId: Schema.String, afterSequence: Schema.optionalKey(Schema.Number) }),
  success: ShellStreamItem,
  error: UnframedError,
  stream: true,
});

export const OrchestrationSubscribeThread = Rpc.make("orchestration.subscribeThread", {
  payload: Schema.Struct({ projectId: Schema.String, threadId: Schema.String, afterSequence: Schema.optionalKey(Schema.Number) }),
  success: ThreadStreamItem,
  error: UnframedError,
  stream: true,
});

export const ProvidersGetStatuses = Rpc.make("providers.getStatuses", {
  payload: Schema.Struct({ refresh: Schema.optionalKey(Schema.Boolean), projectId: Schema.optionalKey(Schema.String) }),
  success: ProviderStatuses,
  error: UnframedError,
});

export const AttachmentsCreateUploadUrl = Rpc.make("attachments.createUploadUrl", {
  payload: CreateUploadUrlInput,
  success: CreateUploadUrlAnswer,
  error: UnframedError,
});

export const OrchestrationSearchThreads = Rpc.make("orchestration.searchThreads", {
  payload: SearchThreadsInput,
  success: SearchThreadsAnswer,
  error: UnframedError,
});

export const OrchestrationGetTurnDiff = Rpc.make("orchestration.getTurnDiff", {
  payload: TurnDiffInput,
  success: TurnDiff,
  error: UnframedError,
});

export const OrchestrationGetFullThreadDiff = Rpc.make("orchestration.getFullThreadDiff", {
  payload: FullThreadDiffInput,
  success: TurnDiff,
  error: UnframedError,
});

export const UnframedRpcs = RpcGroup.make(
  ServerHealth,
  NativeStatusRpc,
  NativePairStartRpc,
  NativeDevicesRpc,
  NativeRevokeRpc,
  NativeItemsRpc,
  NativeSetDialsRpc,
  NativeApplyDialsTextRpc,
  NativePreviewBaseRpc,
  SettingsGet,
  SettingsUpdate,
  SettingsSubscribe,
  SettingsPickFolder,
  ProjectsList,
  ProjectsCreate,
  RepositoriesPickFolder,
  RepositoriesAdd,
  InstancesCreate,
  InstancesRemove,
  InstancesList,
  InstancesStatus,
  InstancesStart,
  InstancesStop,
  InstancesDemand,
  InstancesPrestart,
  InstancesSubscribe,
  InstancesBranches,
  InstancesDiff,
  InstancesPatch,
  InstancesCheckpointChanges,
  InstancesRollBack,
  InstancesRecordStart,
  InstancesRecordStop,
  ScreensShowStates,
  InstancesGitAction,
  RepositoriesRead,
  RepositoriesLocate,
  RepositoriesDismissWarning,
  RepositoriesSetup,
  RepositoriesConfirmLogin,
  RepositoriesSetupVerdict,
  ScreensCapture,
  ScreensPictureLost,
  ScreensPictureLostChanges,
  ScreensStateToken,
  InstancesScreenPort,
  SettingsRemoveKey,
  OAuthStart,
  OAuthPending,
  OAuthCancel,
  OAuthStatus,
  ProjectsRename,
  ProjectsDelete,
  FilesReveal,
  FilesPath,
  PreferencesGet,
  PreferencesSet,
  PreferencesSubscribe,
  ProjectsActivity,
  FilesCopy,
  TestCanvasRead,
  TestCanvasApply,
  TestCanvasChangedSince,
  ModelsList,
  ModelsImagePricing,
  RunImage,
  RecipeRead,
  RecipeCopy,
  RunSubscribe,
  VideoStart,
  VideoPoll,
  VideoForget,
  RunText,
  TextComplete,
  RunAudio,
  VoicesList,
  ElevenLabsStatusRpc,
  SettingsRemoveElevenLabsKey,
  VercelStatusRpc,
  SettingsRemoveVercelKey,
  LibraryList,
  LibrarySave,
  LibraryDelete,
  LibraryCopyFiles,
  OrchestrationDispatchCommand,
  OrchestrationSubscribeShell,
  OrchestrationSubscribeThread,
  ProvidersGetStatuses,
  AttachmentsCreateUploadUrl,
  OrchestrationSearchThreads,
  OrchestrationGetTurnDiff,
  OrchestrationGetFullThreadDiff,
  MotionUpload,
  MotionRenderStart,
  MotionRenderStatus,
  MotionTimelineRpc,
  ArtifactSnapshots,
  ArtifactFileChanges,
  ArtifactOpenLive,
  ComponentPinsSubscribe,
  ComponentUpdates,
  ComponentCopy,
  KitUsage,
  KitExportFile,
  KitSaveToLibrary,
  KitUpdateInLibrary,
  LegacyImportStatus,
  LegacyImportReport,
  LegacyImportMarkSeen,
  LegacyImportRetry,
  AgentConnectionsList,
  AgentConnectionsCreateRpc,
  AgentConnectionsRevokeRpc,
  AgentConnectionsSetSpendLimitRpc,
  SelectionReportRpc,
  SelectionSubscribeRpc,
  ActivityRecordRpc,
  SelectionSnapshotResultRpc,
  IpadStatusRpc,
  IpadSetAvailabilityRpc,
  IpadPairStartRpc,
  IpadDevicesRpc,
  IpadRevokeRpc,
  IpadExportProfileRpc,
  ArtifactSourceTree,
  ArtifactPrepareEdit,
  ArtifactEdit,
  ArtifactApplyDials,
  ArtifactImages,
  NodeRun,
  ChainRun,
  NodeUseVersion,
  NodeRemoveVersion,
  NodeRenders,
  FlowSave,
);
export type UnframedRpcs = typeof UnframedRpcs;
