import { AgentJournalEntrySchema } from "@getpaseo/protocol/agent-journal";
import { AgentQuestionSchema } from "@getpaseo/protocol/agent-questions";
import { AgentGoalStateSchema } from "@getpaseo/protocol/agent-goals";
import { findMountedWindowStart } from "@/agent-stream/history-window";
import { z } from "zod";
import {
  AgentSnapshotPayloadSchema,
  AgentStatusSchema,
  AgentTaskItemSchema,
  CompactionInspectionSchema,
  AgentTimelineItemPayloadSchema,
  WorkspaceGitHubRuntimePayloadSchema,
  WorkspaceProjectMembershipSchema,
  WorkspaceFactoryMembershipSchema,
  ProjectSystemMarkerSchema,
  WorkspaceSystemMembershipSchema,
} from "@getpaseo/protocol/messages";
import { AgentProviderSchema } from "@getpaseo/protocol/provider-manifest";
import type { PluginTimelineData } from "@getpaseo/plugin";
import {
  normalizeProjectDescriptor,
  normalizeWorkspaceDescriptor,
  type Agent,
  type AgentTimelineCursorState,
  type ProjectDescriptor,
  type WorkspaceDescriptor,
} from "@/stores/session-store";
import {
  isUnreconciledLocalUserMessage,
  type AgentToolCallData,
  type StreamItem,
} from "@/types/stream";
import { normalizeAgentSnapshot, projectAgentSnapshot } from "@/utils/agent-snapshots";
import { clearLegacyReplicaCache } from "./legacy-cleanup";
import {
  REPLICA_SINGLETON_ROW_ID,
  type ReplicaRow,
  type ReplicaRowChanges,
  type ReplicaRowKey,
  type ReplicaRowKind,
  type ReplicaRowStore,
} from "./row-store";

export type DirectoryReplicaMutation =
  | { kind: "agent"; type: "upsert"; id: string; value: Agent }
  | { kind: "agent"; type: "delete"; id: string }
  | { kind: "workspace"; type: "upsert"; id: string; value: WorkspaceDescriptor }
  | { kind: "workspace"; type: "delete"; id: string }
  | { kind: "project"; type: "upsert"; id: string; value: ProjectDescriptor }
  | { kind: "project"; type: "delete"; id: string };

export interface CachedDirectory {
  /** Cached agents as painted before a read confirms them: runtime state is left out. */
  agents: Map<string, Agent>;
  workspaces: Map<string, WorkspaceDescriptor>;
  projects: Map<string, ProjectDescriptor>;
  checkpoint?: DirectoryCheckpoint;
  agentResume?: CachedAgentResume;
}

/**
 * A saved agent cursor and the complete agents stored with it. Present only when every agent row
 * is complete and is exactly what the writer of that cursor stored with it.
 */
export interface CachedAgentResume {
  cursor: DirectoryCursor;
  agents: Map<string, Agent>;
}

export interface CachedWorkspace {
  workspace: WorkspaceDescriptor;
  project?: ProjectDescriptor;
}

export interface DirectoryCursor {
  generation: string;
  afterSeq: number;
}

export interface DirectoryCheckpoint {
  projects?: DirectoryCursor;
  workspaces?: DirectoryCursor;
  agents?: DirectoryCursor;
}

export interface CachedTimeline {
  agentId: string;
  items: StreamItem[];
  range: AgentTimelineCursorState | null;
  hasOlder: boolean;
}

const PERSIST_DELAY_MS = 1_000;
const MAX_TIMELINE_ITEMS = 50;
const MAX_CACHE_BYTES = 32 * 1024 * 1024;
const IsoDateSchema = z.iso.datetime();
const TimelinePositionSchema = z.strictObject({
  epoch: z.string(),
  seq: z.number().int().nonnegative(),
});
const PluginTimelineDataSchema: z.ZodType<PluginTimelineData> = z.lazy(() =>
  z.union([
    z.null(),
    z.boolean(),
    z.number(),
    z.string(),
    z.array(PluginTimelineDataSchema),
    z.record(z.string(), PluginTimelineDataSchema),
  ]),
);

const TimelineItemBaseShape = {
  id: z.string(),
  timelineCursor: TimelinePositionSchema.optional(),
  // COMPAT(active-turn-membership): absent on caches written before turn membership.
  turnId: z.string().optional(),
  timestamp: IsoDateSchema,
};

const TodoEntrySchema = z.strictObject({
  text: z.string(),
  completed: z.boolean(),
  id: z.string().optional(),
  status: z.enum(["pending", "in_progress", "review", "blocked", "completed"]).optional(),
  activeForm: z.string().optional(),
});

const TaskActivitySchema = z.discriminatedUnion("type", [
  z.strictObject({ type: z.literal("created"), count: z.number().int().nonnegative() }),
  z.strictObject({
    type: z.enum(["added", "started", "completed"]),
    task: z.string(),
  }),
]);

const ProfileSwitchEndpointSchema = z.strictObject({
  provider: z.string(),
  model: z.string().nullable().optional(),
  profileId: z.string().optional(),
  profileName: z.string().optional(),
});

const StoredTimelineItemSchema = z.discriminatedUnion("kind", [
  z.strictObject({
    ...TimelineItemBaseShape,
    kind: z.literal("user_message"),
    intent: z.literal("goal").optional(),
    clientMessageId: z.string().optional(),
    messageId: z.string().optional(),
    text: z.string(),
  }),
  z.strictObject({
    ...TimelineItemBaseShape,
    kind: z.literal("assistant_message"),
    messageId: z.string().optional(),
    model: z.string().optional(),
    text: z.string(),
    // Reject old caches containing display fragments; refetch the complete source text.
  }),
  z.strictObject({
    ...TimelineItemBaseShape,
    kind: z.literal("thought"),
    text: z.string(),
    status: z.enum(["loading", "ready"]),
  }),
  z.strictObject({
    ...TimelineItemBaseShape,
    kind: z.literal("todo_list"),
    provider: AgentProviderSchema,
    items: z.array(TodoEntrySchema),
    activity: TaskActivitySchema,
  }),
  z.strictObject({
    ...TimelineItemBaseShape,
    kind: z.literal("notification"),
    sourceType: z.enum(["error", "notification"]),
    level: z.enum(["info", "warning", "error"]),
    message: z.string(),
  }),
  z.strictObject({
    ...TimelineItemBaseShape,
    kind: z.literal("compaction"),
    status: z.enum(["loading", "completed"]),
    trigger: z.enum(["auto", "manual"]).optional(),
    preTokens: z.number().nonnegative().optional(),
    compactionId: z.string().optional(),
    inspection: CompactionInspectionSchema.optional(),
  }),
  z.strictObject({
    ...TimelineItemBaseShape,
    kind: z.literal("profile_switch"),
    switchId: z.string(),
    reason: z.enum(["manual", "quota", "auto"]),
    from: ProfileSwitchEndpointSchema,
    to: ProfileSwitchEndpointSchema,
    carriedContextChars: z.number().nonnegative(),
    nativeSession: z.boolean().optional(),
    nativeSessionLost: z.boolean().optional(),
  }),
  z.strictObject({
    ...TimelineItemBaseShape,
    kind: z.literal("tool_call"),
    provider: AgentProviderSchema,
    item: AgentTimelineItemPayloadSchema.refine((item) => item.type === "tool_call"),
  }),
  z.strictObject({
    ...TimelineItemBaseShape,
    kind: z.literal("plugin"),
    pluginId: z.string(),
    pluginItemId: z.string(),
    itemKind: z.string(),
    version: z.number().int().positive(),
    data: PluginTimelineDataSchema,
  }),
]);

const AgentCapabilitiesSchema = z.strictObject({
  supportsGoals: z.boolean().optional(),
  supportsStreaming: z.boolean(),
  supportsSessionPersistence: z.boolean(),
  supportsSessionListing: z.boolean().optional(),
  supportsDynamicModes: z.boolean(),
  supportsMcpServers: z.boolean(),
  supportsReasoningStream: z.boolean(),
  supportsToolInvocations: z.boolean(),
  supportsRewindConversation: z.boolean().optional(),
  supportsRewindFiles: z.boolean().optional(),
  supportsRewindBoth: z.boolean().optional(),
});

const StoredProjectCheckoutSchema = z.union([
  z.strictObject({
    cwd: z.string(),
    isGit: z.literal(false),
    currentBranch: z.null(),
    remoteUrl: z.null(),
    worktreeRoot: z.null(),
    isPaseoOwnedWorktree: z.literal(false),
    mainRepoRoot: z.null(),
  }),
  z.strictObject({
    cwd: z.string(),
    isGit: z.literal(true),
    currentBranch: z.string().nullable(),
    remoteUrl: z.string().nullable(),
    worktreeRoot: z.string(),
    isPaseoOwnedWorktree: z.literal(false),
    mainRepoRoot: z.string().nullable(),
  }),
  z.strictObject({
    cwd: z.string(),
    isGit: z.literal(true),
    currentBranch: z.string().nullable(),
    remoteUrl: z.string().nullable(),
    worktreeRoot: z.string(),
    isPaseoOwnedWorktree: z.literal(true),
    mainRepoRoot: z.string(),
  }),
]);

const StoredProjectPlacementSchema = z.strictObject({
  projectKey: z.string(),
  projectName: z.string(),
  workspaceName: z.string().nullable().optional(),
  checkout: StoredProjectCheckoutSchema,
});

const StoredAgentSnapshotSchema = z.strictObject({
  tasks: z.array(AgentTaskItemSchema).optional(),
  journal: z.array(AgentJournalEntrySchema).optional(),
  questions: z.array(AgentQuestionSchema).optional(),
  goalState: AgentGoalStateSchema.optional(),
  id: z.string(),
  provider: AgentProviderSchema,
  providerUnavailable: z.boolean().optional(),
  cwd: z.string(),
  workspaceId: z.string().optional(),
  model: z.string().nullable(),
  thinkingOptionId: z.string().nullable().optional(),
  createdAt: IsoDateSchema,
  updatedAt: IsoDateSchema,
  lastUserMessageAt: IsoDateSchema.nullable(),
  status: AgentStatusSchema,
  activeTurn: z
    .strictObject({
      turnId: z.string(),
      startedAt: IsoDateSchema.nullable(),
    })
    .nullable()
    .optional(),
  capabilities: AgentCapabilitiesSchema,
  currentModeId: z.string().nullable(),
  availableModes: z.array(z.never()).max(0),
  pendingPermissions: z.array(z.never()).max(0),
  persistence: z.null(),
  lastError: z.string().optional(),
  title: z.string().nullable(),
  labels: z.record(z.string(), z.string()),
  requiresAttention: z.boolean().optional(),
  attentionReason: z.enum(["finished", "error", "permission"]).nullable().optional(),
  attentionTimestamp: IsoDateSchema.nullable().optional(),
  archivedAt: IsoDateSchema.nullable().optional(),
});

const StoredAgentTurnSchema = z.discriminatedUnion("phase", [
  z.strictObject({ phase: z.literal("idle") }),
  z.strictObject({
    phase: z.literal("open"),
    turnId: z.string().nullable(),
    startedAt: IsoDateSchema.nullable(),
  }),
]);

// The lean row older builds write, and the projection cached agents are painted with.
const StoredAgentSchema = z.strictObject({
  snapshot: StoredAgentSnapshotSchema,
  turn: StoredAgentTurnSchema.optional(),
  projectPlacement: StoredProjectPlacementSchema.nullable(),
  lastActivityAt: IsoDateSchema,
});

// A complete agent: every field a full read gives, so a saved cursor can resume over the row.
// Older builds reject it as invalid and read their directory cold.
const StoredFullAgentSchema = z.strictObject({
  version: z.literal(2),
  snapshot: AgentSnapshotPayloadSchema,
  turn: StoredAgentTurnSchema,
  projectPlacement: StoredProjectPlacementSchema.nullable(),
  lastActivityAt: IsoDateSchema,
});

const WorkspaceScriptSchema = z.strictObject({
  scriptName: z.string(),
  type: z.enum(["script", "service"]),
  hostname: z.string(),
  port: z.number().int().positive().nullable(),
  localProxyUrl: z.string().nullable().optional(),
  publicProxyUrl: z.string().nullable().optional(),
  proxyUrl: z.string().nullable(),
  lifecycle: z.enum(["running", "stopped"]),
  health: z.enum(["healthy", "unhealthy"]).nullable(),
  exitCode: z.number().nullable(),
  terminalId: z.string().nullable(),
});

const WorkspaceGitRuntimeSchema = z
  .strictObject({
    currentBranch: z.string().nullable().optional(),
    remoteUrl: z.string().nullable().optional(),
    isPaseoOwnedWorktree: z.boolean().optional(),
    isDirty: z.boolean().nullable().optional(),
    aheadBehind: z.strictObject({ ahead: z.number(), behind: z.number() }).nullable().optional(),
    aheadOfOrigin: z.number().nullable().optional(),
    behindOfOrigin: z.number().nullable().optional(),
  })
  .nullable()
  .optional();

const StoredWorkspaceSchema = z.strictObject({
  // Require both keys: a cursor without these values would preserve the wrong sort on reconnect.
  createdAt: IsoDateSchema.nullable(),
  lastUserMessageAt: IsoDateSchema.nullable(),
  id: z.string(),
  projectId: z.string(),
  projectMembership: WorkspaceProjectMembershipSchema.nullable().optional(),
  factoryMembership: WorkspaceFactoryMembershipSchema.optional(),
  projectSystem: ProjectSystemMarkerSchema.optional(),
  systemMembership: WorkspaceSystemMembershipSchema.optional(),
  // Require lifecycle fields so older lossy rows invalidate only the workspace cursor.
  standing: z.boolean(),
  protected: z.boolean(),
  projectDisplayName: z.string(),
  projectCustomName: z.string().nullable(),
  projectCustomIconRevision: z.string().nullable(),
  projectRootPath: z.string(),
  workspaceDirectory: z.string(),
  worktreeSlug: z.string().optional(),
  projectKind: z.enum(["git", "non_git", "directory"]),
  workspaceKind: z.enum(["directory", "local_checkout", "checkout", "worktree"]),
  // Require the flag so older rows that lost background visibility invalidate the workspace cursor.
  background: z.boolean(),
  name: z.string(),
  title: z.string().nullable(),
  pinnedAt: z.string().nullable(),
  // Optional because entries written before labels existed have none. A cached workspace that
  // dropped them painted its row without its chips and stayed that way: the directory cursor is
  // current on reconnect, so the daemon has nothing newer to send back.
  labels: z.array(z.string()).optional(),
  status: z.enum(["needs_input", "failed", "running", "attention", "done"]),
  statusEnteredAt: IsoDateSchema.nullable(),
  activityAt: z.null(),
  archivingAt: z.string().nullable(),
  diffStat: z.strictObject({ additions: z.number(), deletions: z.number() }).nullable(),
  scripts: z.array(WorkspaceScriptSchema),
  gitRuntime: WorkspaceGitRuntimeSchema,
  githubRuntime: WorkspaceGitHubRuntimePayloadSchema,
  forge: z.string().optional(),
});

const StoredProjectSchema = z.strictObject({
  projectId: z.string(),
  projectKey: z.string().optional(),
  projectDisplayName: z.string(),
  projectCustomName: z.string().nullable(),
  projectCustomIconRevision: z.string().nullable(),
  projectIconRevision: z.string().optional(),
  projectRootPath: z.string(),
  projectKind: z.enum(["git", "non_git", "directory"]),
});

const StoredTimelineSchema = z.strictObject({
  agentId: z.string(),
  items: z.array(StoredTimelineItemSchema),
  range: z
    .strictObject({
      epoch: z.string(),
      startSeq: z.number().int().nonnegative(),
      endSeq: z.number().int().nonnegative(),
    })
    .nullable(),
  hasOlder: z.boolean(),
});

type StoredAgent = z.infer<typeof StoredAgentSchema>;
type StoredFullAgent = z.infer<typeof StoredFullAgentSchema>;
type StoredTimeline = z.infer<typeof StoredTimelineSchema>;
type StoredTimelineItem = z.infer<typeof StoredTimelineItemSchema>;
type StoredToolCall = Extract<StoredTimelineItem, { kind: "tool_call" }>["item"];
type StoredWorkspace = z.infer<typeof StoredWorkspaceSchema>;
type StoredProject = z.infer<typeof StoredProjectSchema>;

interface ReplicaCacheOptions {
  maxBytes?: number;
  clearLegacyCache?: () => Promise<void>;
}

type StructuredReplicaUpsert =
  | { serverId: string; kind: "agent"; id: string; value: Agent }
  | { serverId: string; kind: "workspace"; id: string; value: WorkspaceDescriptor }
  | { serverId: string; kind: "project"; id: string; value: ProjectDescriptor }
  | { serverId: string; kind: "timeline"; id: string; value: CachedTimeline }
  | { serverId: string; kind: "checkpoint"; id: string; value: DirectoryCheckpoint };

const DirectoryCursorSchema = z.strictObject({
  generation: z.string(),
  afterSeq: z.number().int().nonnegative(),
});

const DirectoryCheckpointSchema = z.strictObject({
  projects: DirectoryCursorSchema.optional(),
  workspaces: DirectoryCursorSchema.optional(),
  agents: DirectoryCursorSchema.optional(),
});

// Old checkpoints could describe a baseline that an overlapping refresh had discarded.
// Revalidate directory contents once without evicting cached rows or timelines.
const StoredDirectoryCheckpointSchema = z.strictObject({
  version: z.literal(1),
  cursors: DirectoryCheckpointSchema,
});

function serializeDirectoryCheckpoint(cursors: DirectoryCheckpoint) {
  return { version: 1 as const, cursors };
}

function deserializeDirectoryCheckpoint(payload: string): DirectoryCheckpoint {
  return parseStoredPayload(StoredDirectoryCheckpointSchema, payload).cursors;
}

// Each host's directory record vouches for its directory rows: it is rewritten in every
// transaction that changes an agent, workspace, project or checkpoint row, with a digest of those
// rows as that transaction leaves them, and carries the agent cursor. Rows changed since by another
// tab, an older build or a failed write no longer match it, and the next load trusts no cursor.
const DIRECTORY_RECORD_ROW_ID = "directory";

const RowsDigestSchema = z.number().int().nonnegative();

const StoredDirectoryRecordSchema = z.strictObject({
  version: z.literal(1),
  // One digest per row kind, so rows of one kind changed elsewhere cost only that kind's cursor.
  rows: z.strictObject({
    agent: RowsDigestSchema,
    workspace: RowsDigestSchema,
    project: RowsDigestSchema,
    checkpoint: RowsDigestSchema,
  }),
  agents: DirectoryCursorSchema.optional(),
});

type StoredDirectoryRecord = z.infer<typeof StoredDirectoryRecordSchema>;

function deserializeTimeline(stored: StoredTimeline | null): CachedTimeline | null {
  if (!stored) {
    return null;
  }
  return {
    agentId: stored.agentId,
    items: stored.items.map(deserializeTimelineItem),
    range: stored.range,
    hasOlder: stored.hasOlder,
  };
}

function timelineBase(item: StreamItem) {
  return {
    id: item.id,
    ...(item.timelineCursor ? { timelineCursor: item.timelineCursor } : {}),
    ...(item.turnId ? { turnId: item.turnId } : {}),
    timestamp: item.timestamp.toISOString(),
  };
}

function serializeAgentToolCall(data: AgentToolCallData): StoredToolCall {
  const base = {
    type: "tool_call" as const,
    callId: data.callId,
    name: data.name,
    detail: data.detail,
    ...(data.metadata ? { metadata: data.metadata } : {}),
    ...(data.agentMessage ? { agentMessage: data.agentMessage } : {}),
  };
  switch (data.status) {
    case "running":
    case "completed":
    case "canceled":
      return { ...base, status: data.status, error: null };
    case "failed":
      return { ...base, status: data.status, error: data.error };
  }
}

// Its own function so each optional field added to a reply does not count against the
// serializer's branch limit.
function serializeAssistantMessage(
  base: ReturnType<typeof timelineBase>,
  item: Extract<StreamItem, { kind: "assistant_message" }>,
): StoredTimelineItem {
  return {
    ...base,
    kind: item.kind,
    ...(item.messageId ? { messageId: item.messageId } : {}),
    ...(item.model ? { model: item.model } : {}),
    text: item.text,
  };
}

function serializeTimelineItem(item: StreamItem): StoredTimelineItem | null {
  const base = timelineBase(item);
  switch (item.kind) {
    case "user_message":
      return {
        ...base,
        kind: item.kind,
        ...(item.clientMessageId ? { clientMessageId: item.clientMessageId } : {}),
        ...(item.intent ? { intent: item.intent } : {}),
        ...(item.messageId ? { messageId: item.messageId } : {}),
        text: item.text,
      };
    case "assistant_message":
      return serializeAssistantMessage(base, item);
    case "thought":
      return { ...base, kind: item.kind, text: item.text, status: item.status };
    case "todo_list":
      return {
        ...base,
        kind: item.kind,
        provider: item.provider,
        items: item.items,
        activity: item.activity,
      };
    case "notification":
      return {
        ...base,
        kind: item.kind,
        sourceType: item.sourceType,
        level: item.level,
        message: item.message,
      };
    case "compaction":
      return {
        ...base,
        kind: item.kind,
        status: item.status,
        ...(item.trigger ? { trigger: item.trigger } : {}),
        ...(item.preTokens !== undefined ? { preTokens: item.preTokens } : {}),
        ...(item.compactionId !== undefined ? { compactionId: item.compactionId } : {}),
        ...(item.inspection !== undefined ? { inspection: item.inspection } : {}),
      };
    case "profile_switch":
      return {
        ...base,
        kind: item.kind,
        switchId: item.switchId,
        reason: item.reason,
        from: item.from,
        to: item.to,
        carriedContextChars: item.carriedContextChars,
        ...(item.nativeSession ? { nativeSession: true } : {}),
        ...(item.nativeSessionLost ? { nativeSessionLost: true } : {}),
      };
    case "tool_call":
      if (item.payload.source !== "agent") return null;
      return {
        ...base,
        kind: item.kind,
        provider: item.payload.data.provider,
        item: serializeAgentToolCall(item.payload.data),
      };
    case "plugin":
      return {
        ...base,
        kind: item.kind,
        pluginId: item.pluginId,
        pluginItemId: item.pluginItemId,
        itemKind: item.itemKind,
        version: item.version,
        data: item.data,
      };
  }
}

function deserializeTimelineItem(item: StoredTimelineItem): StreamItem {
  if (item.kind === "plugin") {
    return {
      id: item.id,
      ...(item.timelineCursor ? { timelineCursor: item.timelineCursor } : {}),
      ...(item.turnId ? { turnId: item.turnId } : {}),
      timestamp: new Date(item.timestamp),
      kind: item.kind,
      pluginId: item.pluginId,
      pluginItemId: item.pluginItemId,
      itemKind: item.itemKind,
      version: item.version,
      data: item.data,
    };
  }
  if (item.kind === "profile_switch") {
    return {
      id: item.id,
      ...(item.timelineCursor ? { timelineCursor: item.timelineCursor } : {}),
      ...(item.turnId ? { turnId: item.turnId } : {}),
      timestamp: new Date(item.timestamp),
      kind: item.kind,
      switchId: item.switchId,
      reason: item.reason,
      from: item.from,
      to: item.to,
      carriedContextChars: item.carriedContextChars,
      ...(item.nativeSession ? { nativeSession: true } : {}),
      ...(item.nativeSessionLost ? { nativeSessionLost: true } : {}),
    };
  }
  return deserializeBuiltinTimelineItem(item);
}

function builtinTimelineBase(item: StoredTimelineItem) {
  return {
    id: item.id,
    ...(item.timelineCursor ? { timelineCursor: item.timelineCursor } : {}),
    ...(item.turnId ? { turnId: item.turnId } : {}),
    timestamp: new Date(item.timestamp),
  };
}

function deserializeBuiltinTimelineItem(
  item: Exclude<StoredTimelineItem, { kind: "plugin" | "profile_switch" }>,
): StreamItem {
  const base = builtinTimelineBase(item);
  switch (item.kind) {
    case "user_message":
      return {
        ...base,
        kind: item.kind,
        ...(item.clientMessageId ? { clientMessageId: item.clientMessageId } : {}),
        ...(item.intent ? { intent: item.intent } : {}),
        ...(item.messageId ? { messageId: item.messageId } : {}),
        text: item.text,
      };
    case "assistant_message":
      return {
        ...base,
        kind: item.kind,
        ...(item.messageId ? { messageId: item.messageId } : {}),
        ...(item.model ? { model: item.model } : {}),
        text: item.text,
      };
    case "thought":
      return { ...base, kind: item.kind, text: item.text, status: item.status };
    case "todo_list":
      return {
        ...base,
        kind: item.kind,
        provider: item.provider,
        items: item.items,
        activity: item.activity,
      };
    case "notification":
      return {
        ...base,
        kind: item.kind,
        sourceType: item.sourceType,
        level: item.level,
        message: item.message,
      };
    case "compaction":
      return {
        ...base,
        kind: item.kind,
        status: item.status,
        ...(item.trigger ? { trigger: item.trigger } : {}),
        ...(item.preTokens !== undefined ? { preTokens: item.preTokens } : {}),
        ...(item.compactionId !== undefined ? { compactionId: item.compactionId } : {}),
        ...(item.inspection !== undefined ? { inspection: item.inspection } : {}),
      };
    case "tool_call": {
      const tool = item.item;
      if (tool.type !== "tool_call") {
        throw new Error("Stored tool call contains a non-tool timeline item");
      }
      return {
        ...base,
        kind: item.kind,
        payload: {
          source: "agent",
          data: {
            provider: item.provider,
            callId: tool.callId,
            name: tool.name,
            status: tool.status,
            error: tool.error,
            detail: tool.detail,
            ...(tool.metadata ? { metadata: tool.metadata } : {}),
            ...(tool.agentMessage ? { agentMessage: tool.agentMessage } : {}),
          },
        },
      };
    }
  }
}

function serializeProjectPlacement(agent: Agent): StoredAgent["projectPlacement"] {
  return agent.projectPlacement ?? null;
}

function cachedGoalState(state: Agent["goalState"]): Agent["goalState"] {
  return state ? { status: "loading", goal: state.goal } : undefined;
}

function serializeAgentTurn(agent: Agent): NonNullable<StoredAgent["turn"]> {
  if (agent.turn.phase === "idle") return { phase: "idle" };
  return {
    phase: "open",
    turnId: agent.turn.turnId,
    startedAt: agent.turn.startedAt?.toISOString() ?? null,
  };
}

function serializeLeanAgent(agent: Agent): StoredAgent {
  const snapshot = {
    id: agent.id,
    provider: agent.provider,
    providerUnavailable: agent.providerUnavailable,
    cwd: agent.cwd,
    ...(agent.workspaceId ? { workspaceId: agent.workspaceId } : {}),
    model: agent.model,
    thinkingOptionId: agent.thinkingOptionId ?? null,
    createdAt: agent.createdAt.toISOString(),
    updatedAt: agent.updatedAt.toISOString(),
    lastUserMessageAt: agent.lastUserMessageAt?.toISOString() ?? null,
    status: agent.status,
    ...(agent.turn.phase === "open" && agent.turn.turnId
      ? {
          activeTurn: {
            turnId: agent.turn.turnId,
            startedAt: agent.turn.startedAt?.toISOString() ?? null,
          },
        }
      : {}),
    capabilities: {
      supportsGoals: agent.capabilities.supportsGoals,
      supportsStreaming: agent.capabilities.supportsStreaming,
      supportsSessionPersistence: agent.capabilities.supportsSessionPersistence,
      ...(agent.capabilities.supportsSessionListing !== undefined
        ? { supportsSessionListing: agent.capabilities.supportsSessionListing }
        : {}),
      supportsDynamicModes: agent.capabilities.supportsDynamicModes,
      supportsMcpServers: agent.capabilities.supportsMcpServers,
      supportsReasoningStream: agent.capabilities.supportsReasoningStream,
      supportsToolInvocations: agent.capabilities.supportsToolInvocations,
      ...(agent.capabilities.supportsRewindConversation !== undefined
        ? { supportsRewindConversation: agent.capabilities.supportsRewindConversation }
        : {}),
      ...(agent.capabilities.supportsRewindFiles !== undefined
        ? { supportsRewindFiles: agent.capabilities.supportsRewindFiles }
        : {}),
      ...(agent.capabilities.supportsRewindBoth !== undefined
        ? { supportsRewindBoth: agent.capabilities.supportsRewindBoth }
        : {}),
    },
    currentModeId: agent.currentModeId,
    availableModes: [],
    pendingPermissions: [],
    goalState: cachedGoalState(agent.goalState),
    tasks: agent.tasks,
    journal: agent.journal,
    questions: agent.questions,
    persistence: null,
    ...(agent.lastError ? { lastError: agent.lastError } : {}),
    profile: agent.profile,
    quotaPausedAt: agent.quotaPausedAt,
    usageLimitHold: agent.usageLimitHold,
    title: agent.title,
    labels: agent.labels,
    requiresAttention: agent.requiresAttention ?? false,
    attentionReason: agent.attentionReason ?? null,
    attentionTimestamp: agent.attentionTimestamp?.toISOString() ?? null,
    archivedAt: agent.archivedAt?.toISOString() ?? null,
  };
  return {
    snapshot,
    turn: serializeAgentTurn(agent),
    projectPlacement: serializeProjectPlacement(agent),
    lastActivityAt: agent.lastActivityAt.toISOString(),
  };
}

function deserializeLeanAgent(serverId: string, stored: StoredAgent): Agent {
  return restoreAgent(normalizeAgentSnapshot(stored.snapshot, serverId), stored);
}

function restoreAgent(
  normalized: ReturnType<typeof normalizeAgentSnapshot>,
  stored: Pick<StoredAgent, "turn" | "projectPlacement" | "lastActivityAt">,
): Agent {
  let turn = normalized.turn;
  if (stored.turn?.phase === "idle") turn = { phase: "idle", cancellationRequestId: null };
  if (stored.turn?.phase === "open") {
    turn = {
      phase: "open",
      turnId: stored.turn.turnId,
      startedAt: stored.turn.startedAt ? new Date(stored.turn.startedAt) : null,
      cancellationRequestId: null,
    };
  }
  return {
    ...normalized,
    turn,
    lastActivityAt: new Date(stored.lastActivityAt),
    projectPlacement: stored.projectPlacement,
  };
}

function serializeAgent(agent: Agent): StoredFullAgent {
  return {
    version: 2,
    snapshot: {
      ...projectAgentSnapshot(agent),
      // The wire projection leaves these out; a resumed agent keeps what its read gave.
      ...(agent.defaultModelId ? { defaultModelId: agent.defaultModelId } : {}),
      ...(agent.hosted !== undefined ? { hosted: agent.hosted } : {}),
    },
    turn: serializeAgentTurn(agent),
    projectPlacement: serializeProjectPlacement(agent),
    lastActivityAt: agent.lastActivityAt.toISOString(),
  };
}

function deserializeFullAgent(serverId: string, stored: StoredFullAgent): Agent {
  return restoreAgent(normalizeAgentSnapshot(stored.snapshot, serverId), stored);
}

/**
 * What a cached agent shows until a read confirms it: pending permissions, modes, usage,
 * background work and the like are runtime state, and the goal shows as loading.
 */
function leanCachedAgent(serverId: string, agent: Agent): Agent {
  // Through JSON, as a lean row would be stored, so absent fields stay absent.
  return deserializeLeanAgent(serverId, JSON.parse(JSON.stringify(serializeLeanAgent(agent))));
}

interface ParsedAgentRow {
  agent: Agent;
  /** The complete agent, for a row this build wrote; absent for a lean row from an older one. */
  full?: Agent;
}

function parseAgentRow(serverId: string, row: ReplicaRow): ParsedAgentRow {
  const value = parseJsonPayload(row.payload);
  if (StoredFullAgentSchema.safeParse(value).success) {
    // The stored value, not the parsed one: parsing would add wire defaults the agent lacked.
    const stored = value as StoredFullAgent;
    if (stored.snapshot.id !== row.id) throw new Error("Replica agent row id mismatch");
    const agent = deserializeFullAgent(serverId, stored);
    return { agent: leanCachedAgent(serverId, agent), full: agent };
  }
  const lean = StoredAgentSchema.safeParse(value);
  if (!lean.success) throw new Error("Invalid replica row payload");
  if (lean.data.snapshot.id !== row.id) throw new Error("Replica agent row id mismatch");
  return { agent: deserializeLeanAgent(serverId, lean.data) };
}

function restoreWorkspace(stored: StoredWorkspace): WorkspaceDescriptor {
  return normalizeWorkspaceDescriptor({ ...stored, createdAt: stored.createdAt ?? undefined });
}

function serializeWorkspace(workspace: WorkspaceDescriptor): StoredWorkspace {
  return {
    createdAt: workspace.createdAt?.toISOString() ?? null,
    lastUserMessageAt: workspace.lastUserMessageAt?.toISOString() ?? null,
    id: workspace.id,
    projectId: workspace.projectId,
    projectMembership: workspace.projectMembership,
    factoryMembership: workspace.factoryMembership,
    projectSystem: workspace.projectSystem,
    systemMembership: workspace.systemMembership,
    standing: workspace.standing ?? false,
    protected: workspace.protected ?? false,
    projectDisplayName: workspace.projectDisplayName,
    projectCustomName: workspace.projectCustomName ?? null,
    projectCustomIconRevision: workspace.projectCustomIconRevision ?? null,
    projectRootPath: workspace.projectRootPath,
    workspaceDirectory: workspace.workspaceDirectory,
    worktreeSlug: workspace.worktreeSlug,
    projectKind: workspace.projectKind,
    workspaceKind: workspace.workspaceKind,
    background: workspace.background ?? false,
    name: workspace.name,
    title: workspace.title ?? null,
    pinnedAt: workspace.pinnedAt ?? null,
    labels: workspace.labels,
    status: workspace.status,
    statusEnteredAt: workspace.statusEnteredAt?.toISOString() ?? null,
    activityAt: null,
    archivingAt: workspace.archivingAt,
    diffStat: workspace.diffStat,
    scripts: workspace.scripts.map((script) => ({
      scriptName: script.scriptName,
      type: script.type,
      hostname: script.hostname,
      port: script.port,
      ...(script.localProxyUrl !== undefined ? { localProxyUrl: script.localProxyUrl } : {}),
      ...(script.publicProxyUrl !== undefined ? { publicProxyUrl: script.publicProxyUrl } : {}),
      proxyUrl: script.proxyUrl,
      lifecycle: script.lifecycle,
      health: script.health,
      exitCode: script.exitCode,
      terminalId: script.terminalId,
    })),
    gitRuntime: workspace.gitRuntime,
    githubRuntime: workspace.githubRuntime,
    forge: workspace.forge,
  };
}

function serializeProject(project: ProjectDescriptor): StoredProject {
  return {
    projectId: project.projectId,
    ...(project.projectKey ? { projectKey: project.projectKey } : {}),
    projectDisplayName: project.projectDisplayName,
    projectCustomName: project.projectCustomName,
    projectCustomIconRevision: project.projectCustomIconRevision ?? null,
    projectIconRevision: project.projectIconRevision,
    projectRootPath: project.projectRootPath,
    projectKind: project.projectKind,
  };
}

function isTimelineItemStoredLosslessly(item: StreamItem): boolean {
  switch (item.kind) {
    case "user_message":
      return (item.images?.length ?? 0) === 0 && (item.attachments?.length ?? 0) === 0;
    case "tool_call":
      return item.payload.source === "agent";
    default:
      return true;
  }
}

function serializeTimeline(timeline: CachedTimeline): StoredTimeline | null {
  const canonicalItems = timeline.items.filter(
    (item) => item.kind !== "user_message" || !isUnreconciledLocalUserMessage(item),
  );
  const start = findMountedWindowStart({
    items: canonicalItems,
    minMountedCount: MAX_TIMELINE_ITEMS,
  });
  const items = canonicalItems
    .slice(start)
    .map(serializeTimelineItem)
    .filter((item) => item !== null);
  const range = timeline.range;
  const canPersistCoverage =
    range !== null &&
    range.retainedRanges === undefined &&
    canonicalItems.length <= MAX_TIMELINE_ITEMS &&
    items.length === canonicalItems.length &&
    canonicalItems.every(
      (item) =>
        isTimelineItemStoredLosslessly(item) &&
        item.timelineCursor?.epoch === range.epoch &&
        item.timelineCursor.seq >= range.startSeq &&
        item.timelineCursor.seq <= range.endSeq,
    ) &&
    canonicalItems.some((item) => item.timelineCursor?.seq === range.endSeq);
  return {
    agentId: timeline.agentId,
    items,
    range: canPersistCoverage
      ? { epoch: range.epoch, startSeq: range.startSeq, endSeq: range.endSeq }
      : null,
    hasOlder: canPersistCoverage ? timeline.hasOlder : false,
  };
}

function rowKey(key: Pick<ReplicaRowKey, "kind" | "id">): string {
  return `${key.kind}\u0000${key.id}`;
}

function pendingRowKey(key: ReplicaRowKey): string {
  return `${key.serverId}\u0000${rowKey(key)}`;
}

interface RowDigest {
  bytes: number;
  hash: number;
}

/** Moves changes to the host their rows belong to now; a removed host's are left out. */
function remapHostChanges(
  changes: ReplicaRowChanges,
  moves: ReadonlyMap<string, string | null>,
): ReplicaRowChanges {
  if (moves.size === 0) return changes;
  const remap = <T extends ReplicaRowKey>(rows: readonly T[]): T[] =>
    rows.flatMap((row) => {
      const serverId = moves.has(row.serverId) ? moves.get(row.serverId) : row.serverId;
      return serverId ? [{ ...row, serverId }] : [];
    });
  return { upserts: remap(changes.upserts), deletes: remap(changes.deletes) };
}

/**
 * What the stored index keeps per row instead of its payload, which only the row store holds:
 * size for the budget, a digest to skip rewriting an unchanged row, and a timeline's recency
 * for eviction.
 */
interface StoredRowEntry extends RowDigest {
  kind: ReplicaRowKind;
  id: string;
  recency: number;
}

// Rows are immutable once materialized, so a persist digests each one once.
const rowDigestCache = new WeakMap<ReplicaRow, RowDigest>();

// The count avoids the JS Buffer polyfill, which materialises the whole byte array just to
// measure it.
function utf8ByteLength(text: string): number {
  let bytes = 0;
  for (let index = 0; index < text.length; index += 1) {
    const code = text.charCodeAt(index);
    if (code < 0x80) bytes += 1;
    else if (code < 0x800) bytes += 2;
    else if (code >= 0xd800 && code <= 0xdbff) {
      bytes += 4;
      index += 1;
    } else bytes += 3;
  }
  return bytes;
}

// A 53-bit content hash (cyrb53). A false match would skip a changed write, so a row counts as
// unchanged only with the same key, size and hash: about a 2^-53 chance per comparison of two
// different payloads. It runs as its own loop because merging it into the byte count is slower.
function contentHash(text: string): number {
  let h1 = 0xdeadbeef;
  let h2 = 0x41c6ce57;
  for (let index = 0; index < text.length; index += 1) {
    const code = text.charCodeAt(index);
    h1 = Math.imul(h1 ^ code, 2654435761);
    h2 = Math.imul(h2 ^ code, 1597334677);
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507);
  h1 ^= Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507);
  h2 ^= Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  return 4294967296 * (2097151 & h2) + (h1 >>> 0);
}

function digestPayload(payload: string): RowDigest {
  return { bytes: utf8ByteLength(payload), hash: contentHash(payload) };
}

function rowDigest(row: ReplicaRow): RowDigest {
  let digest = rowDigestCache.get(row);
  if (digest === undefined) {
    digest = digestPayload(row.payload);
    rowDigestCache.set(row, digest);
  }
  return digest;
}

// Rows are immutable once materialized, so a write keeps the rank its timeline value gave.
const timelineRecencyCache = new WeakMap<ReplicaRow, number>();

/** When a stored timeline item happened; anything else ranks oldest. */
function itemRecency(item: unknown): number {
  if (typeof item !== "object" || item === null || !("timestamp" in item)) return 0;
  if (typeof item.timestamp !== "string") return 0;
  const time = Date.parse(item.timestamp);
  return Number.isNaN(time) ? 0 : time;
}

/** The opening quote of the JSON string whose closing quote is at `end`, or -1. */
function openingQuote(payload: string, end: number): number {
  let index = end;
  while (index > 0) {
    index = payload.lastIndexOf('"', index - 1);
    if (index < 0) return -1;
    let backslashes = 0;
    while (payload.charCodeAt(index - 1 - backslashes) === 0x5c) backslashes += 1;
    // Inside a string every quote is escaped, so the first unescaped one opens it.
    if (backslashes % 2 === 0) return index;
  }
  return -1;
}

/**
 * A timeline's eviction rank: when the last element of its `items` array happened, the same value
 * a write takes from the timeline it stores, so a row ranks the same while this page runs as after
 * a reload, whichever build wrote it. `items` is a stored timeline's only array member, so it is
 * the last array that closes one level inside the payload. Walks back to it, stepping over strings
 * and counting nesting, and parses only its last element; raw JSON inside an item (tool input and
 * output, metadata, plugin data) is nested deeper and cannot be taken for it. A malformed or
 * item-less timeline ranks oldest.
 */
function timelineRecency(payload: string): number {
  let close = payload.length - 1;
  while (close >= 0 && /\s/.test(payload[close])) close -= 1;
  if (payload[close] !== "}") return 0;
  const itemsEnd = previousAtLevel(payload, close - 1, "]");
  if (itemsEnd < 0) return 0;
  const elementStart = previousAtLevel(payload, itemsEnd - 1, ",[") + 1;
  if (elementStart <= 0) return 0;
  try {
    return itemRecency(JSON.parse(payload.slice(elementStart, itemsEnd)));
  } catch {
    return 0;
  }
}

/**
 * Walks back from `from` within one level of nesting, stepping over strings and nested values,
 * to the nearest of the `stops` characters at that level; -1 when it leaves the level first.
 */
function previousAtLevel(payload: string, from: number, stops: string): number {
  let depth = 0;
  for (let index = from; index >= 0; index -= 1) {
    const char = payload[index];
    if (char === '"') {
      index = openingQuote(payload, index);
    } else if (depth === 0 && stops.includes(char)) {
      return index;
    } else if (char === "}" || char === "]") {
      depth += 1;
    } else if (char === "{" || char === "[") {
      if (depth === 0) return -1;
      depth -= 1;
    }
  }
  return -1;
}

function isDirectoryRecord(key: Pick<ReplicaRowKey, "kind" | "id">): boolean {
  return key.kind === "checkpoint" && key.id === DIRECTORY_RECORD_ROW_ID;
}

/** The rows a directory record vouches for: every row but timelines and the record itself. */
function isRecordedDirectoryRow(key: Pick<ReplicaRowKey, "kind" | "id">): boolean {
  return key.kind !== "timeline" && !isDirectoryRecord(key);
}

// Code-unit order, which unlike localeCompare is the same in every runtime.
function compareIds(left: string, right: string): number {
  if (left === right) return 0;
  return left < right ? -1 : 1;
}

type DirectoryRowsDigest = StoredDirectoryRecord["rows"];
type DirectoryRowKind = keyof DirectoryRowsDigest;

const DIRECTORY_ENTITY_KINDS = {
  agents: "agent",
  workspaces: "workspace",
  projects: "project",
} as const;

/** Identifies one host's directory rows of each kind by each row's id, size and content hash. */
function directoryRowsDigest(
  rows: Iterable<RowDigest & { kind: ReplicaRowKind; id: string }>,
): DirectoryRowsDigest {
  const entries: Record<DirectoryRowKind, Array<readonly [string, number, number]>> = {
    agent: [],
    workspace: [],
    project: [],
    checkpoint: [],
  };
  for (const row of rows) {
    if (isRecordedDirectoryRow(row)) {
      entries[row.kind as DirectoryRowKind].push([row.id, row.bytes, row.hash]);
    }
  }
  const digest = (kind: DirectoryRowKind) => {
    const sorted = entries[kind].sort((left, right) => compareIds(left[0], right[0]));
    return contentHash(JSON.stringify(sorted));
  };
  return {
    agent: digest("agent"),
    workspace: digest("workspace"),
    project: digest("project"),
    checkpoint: digest("checkpoint"),
  };
}

function storedRowsDigest(rows: readonly ReplicaRow[]): DirectoryRowsDigest {
  return directoryRowsDigest(
    rows.map((row) => ({ kind: row.kind, id: row.id, ...digestPayload(row.payload) })),
  );
}

/**
 * The row kinds a host's directory record vouches for in `rows`: none without a record, or when
 * the checkpoint row is not the one the record was written with.
 */
function vouchedRowKinds(
  record: StoredDirectoryRecord | undefined,
  rows: readonly ReplicaRow[],
): Set<DirectoryRowKind> {
  if (!record) return new Set();
  const digest = storedRowsDigest(rows);
  if (digest.checkpoint !== record.rows.checkpoint) return new Set();
  const kinds = Object.keys(digest) as DirectoryRowKind[];
  return new Set(kinds.filter((kind) => digest[kind] === record.rows[kind]));
}

/** Whether a host's stored rows are all those its directory record was written with. */
function directoryRecordMatches(rows: readonly ReplicaRow[]): boolean {
  const recordRow = rows.find(isDirectoryRecord);
  if (!recordRow) return !rows.some(isRecordedDirectoryRow);
  const record = StoredDirectoryRecordSchema.safeParse(parseJsonPayload(recordRow.payload));
  return record.success && vouchedRowKinds(record.data, rows).size === 4;
}

function storedRowEntry(row: ReplicaRow, digest: RowDigest): StoredRowEntry {
  const recency =
    row.kind === "timeline" ? (timelineRecencyCache.get(row) ?? timelineRecency(row.payload)) : 0;
  return { kind: row.kind, id: row.id, bytes: digest.bytes, hash: digest.hash, recency };
}

function sumRowBytes(rows: Iterable<RowDigest>): number {
  let bytes = 0;
  for (const row of rows) bytes += row.bytes;
  return bytes;
}

function parseJsonPayload(payload: string): unknown {
  return JSON.parse(payload);
}

function parseStoredPayload<Value>(schema: z.ZodType<Value>, payload: string): Value {
  const parsed = schema.safeParse(parseJsonPayload(payload));
  if (!parsed.success) throw new Error("Invalid replica row payload");
  return parsed.data;
}

interface DirectoryReadAccumulator {
  agents: Map<string, Agent>;
  workspaces: Map<string, WorkspaceDescriptor>;
  projects: Map<string, ProjectDescriptor>;
  checkpoint?: DirectoryCheckpoint;
  fullAgents: Map<string, Agent>;
  record?: StoredDirectoryRecord;
}

interface AgentResume {
  cursor: DirectoryCursor;
  agentIds: Set<string>;
}

interface PendingReplicaChanges {
  upserts: StructuredReplicaUpsert[];
  deletes: ReplicaRowKey[];
  baselines: Set<string>;
  agentResumes: Set<string>;
  // Each host's agent cursor as of these rows; a cursor set while they are written waits for
  // the write that carries its own rows.
  resumes: Map<string, AgentResume>;
}

function applyDirectoryRow(
  serverId: string,
  row: ReplicaRow,
  result: DirectoryReadAccumulator,
): void {
  switch (row.kind) {
    case "agent": {
      const parsed = parseAgentRow(serverId, row);
      result.agents.set(row.id, parsed.agent);
      if (parsed.full) result.fullAgents.set(row.id, parsed.full);
      return;
    }
    case "workspace": {
      const stored = parseStoredPayload(StoredWorkspaceSchema, row.payload);
      if (stored.id !== row.id) throw new Error("Replica workspace row id mismatch");
      result.workspaces.set(row.id, restoreWorkspace(stored));
      return;
    }
    case "project": {
      const stored = parseStoredPayload(StoredProjectSchema, row.payload);
      if (stored.projectId !== row.id) throw new Error("Replica project row id mismatch");
      result.projects.set(row.id, normalizeProjectDescriptor(stored));
      return;
    }
    case "checkpoint":
      if (row.id === DIRECTORY_RECORD_ROW_ID) {
        result.record = parseStoredPayload(StoredDirectoryRecordSchema, row.payload);
        return;
      }
      if (row.id !== REPLICA_SINGLETON_ROW_ID) {
        throw new Error("Replica checkpoint row id mismatch");
      }
      result.checkpoint = deserializeDirectoryCheckpoint(row.payload);
      return;
    default:
      return;
  }
}

/** The read with only the cursors whose rows the directory record vouches for. */
function withVouchedCursors(
  read: Omit<DirectoryReadAccumulator, "fullAgents" | "record">,
  vouched: ReadonlySet<DirectoryRowKind>,
  agentResume: CachedAgentResume | undefined,
): CachedDirectory {
  const { checkpoint, ...directory } = read;
  let cursors: DirectoryCheckpoint | undefined;
  if (checkpoint && vouched.has("checkpoint")) {
    cursors = { ...checkpoint };
    for (const [entity, kind] of Object.entries(DIRECTORY_ENTITY_KINDS)) {
      if (!vouched.has(kind)) delete cursors[entity as keyof DirectoryCheckpoint];
    }
  }
  return {
    ...directory,
    ...(cursors ? { checkpoint: cursors } : {}),
    ...(agentResume ? { agentResume } : {}),
  };
}

/**
 * The saved agent cursor and its agents, when the record vouches for the rows read and every
 * agent row is complete.
 */
function resumableAgents(
  rows: readonly ReplicaRow[],
  fullAgents: Map<string, Agent>,
  record: StoredDirectoryRecord,
): CachedAgentResume | undefined {
  if (!record.agents) return undefined;
  if (rows.some((row) => row.kind === "agent" && !fullAgents.has(row.id))) return undefined;
  return { cursor: record.agents, agents: fullAgents };
}

function directoryEntityForRow(row: ReplicaRow): keyof DirectoryCheckpoint | undefined {
  if (row.kind === "agent") return "agents";
  if (row.kind === "workspace") return "workspaces";
  if (row.kind === "project") return "projects";
  return undefined;
}

interface ReplicaRead {
  serverId: string;
  kinds: readonly ReplicaRowKind[];
  ids?: readonly string[];
  invalidated: boolean;
}

function matchesReplicaRead(read: ReplicaRead, row: ReplicaRowKey): boolean {
  return (
    read.serverId === row.serverId &&
    read.kinds.includes(row.kind) &&
    (!read.ids || read.ids.includes(row.id))
  );
}

export class ReplicaCache {
  private readonly activeServerIds = new Set<string>();
  private readonly activeReads = new Set<ReplicaRead>();
  // Per host, what lists the chats its viewer holds in memory.
  private readonly timelinesInUse = new Map<string, () => Iterable<string>>();
  private readonly storedRows = new Map<string, Map<string, StoredRowEntry>>();
  private readonly hostBytes = new Map<string, number>();
  private readonly hostWriteOrder = new Map<string, true>();
  private pendingUpserts = new Map<string, StructuredReplicaUpsert>();
  private pendingDeletes = new Map<string, ReplicaRowKey>();
  private pendingBaselines = new Set<string>();
  // The hosts whose baseline the write in flight carries.
  private baselinesInFlight: ReadonlySet<string> = new Set();
  // Per host, the agent cursor its agent rows describe and the agents it covers. Every write of
  // an agent row rewrites the cursor's row with it; `pendingAgentResumes` marks a changed cursor.
  private readonly agentResumes = new Map<string, AgentResume>();
  private pendingAgentResumes = new Set<string>();
  private readonly invalidatedHosts = new Set<string>();
  // Hosts whose stored directory no record vouched for when the index loaded: the next write
  // deletes their cursors.
  private readonly unvouchedHosts = new Set<string>();
  // For each write in flight, the hosts removed (null) or renamed since it began, so the index
  // follows its rows to where the queued deleteHost or renameHost leaves them.
  private readonly hostMoves = new Set<Map<string, string | null>>();
  private readonly maxBytes: number;
  private totalBytes = 0;
  private persistTimer: ReturnType<typeof setTimeout> | null = null;
  private writeQueue: Promise<void> = Promise.resolve();
  private preparePromise: Promise<void> | null = null;
  private storedIndexPromise: Promise<void> | null = null;

  constructor(
    private readonly rowStore: ReplicaRowStore,
    options: ReplicaCacheOptions = {},
  ) {
    this.maxBytes = Math.max(options.maxBytes ?? MAX_CACHE_BYTES, 0);
    this.clearLegacyCache = options.clearLegacyCache ?? clearLegacyReplicaCache;
  }

  private readonly clearLegacyCache: () => Promise<void>;

  async readAgent(serverId: string, agentId: string): Promise<Agent | undefined> {
    const rows = await this.readRows(serverId, ["agent"], [agentId]);
    const row = rows[0];
    if (!row) return undefined;
    try {
      return parseAgentRow(serverId, row).agent;
    } catch {
      await this.deleteInvalidRow(row);
      return undefined;
    }
  }

  async readWorkspace(serverId: string, workspaceId: string): Promise<CachedWorkspace | undefined> {
    const workspaceRow = (await this.readRows(serverId, ["workspace"], [workspaceId]))[0];
    if (!workspaceRow) return undefined;
    let workspace: WorkspaceDescriptor;
    try {
      const stored = parseStoredPayload(StoredWorkspaceSchema, workspaceRow.payload);
      if (stored.id !== workspaceRow.id) throw new Error("Replica workspace row id mismatch");
      workspace = restoreWorkspace(stored);
    } catch {
      await this.deleteInvalidRow(workspaceRow);
      return undefined;
    }

    let project: ProjectDescriptor | undefined;
    const projectRow = (await this.readRows(serverId, ["project"], [workspace.projectId]))[0];
    if (projectRow) {
      try {
        const stored = parseStoredPayload(StoredProjectSchema, projectRow.payload);
        if (stored.projectId !== projectRow.id) throw new Error("Replica project row id mismatch");
        project = normalizeProjectDescriptor(stored);
      } catch {
        await this.deleteInvalidRow(projectRow);
      }
    }

    return { workspace, ...(project ? { project } : {}) };
  }

  async readDirectory(serverId: string): Promise<CachedDirectory> {
    const rows = await this.readRows(serverId, ["agent", "workspace", "project", "checkpoint"]);
    const result: DirectoryReadAccumulator = {
      agents: new Map(),
      workspaces: new Map(),
      projects: new Map(),
      fullAgents: new Map(),
    };
    const invalidEntities = new Set<keyof DirectoryCheckpoint>();
    const invalidRows: ReplicaRow[] = [];
    for (const row of rows) {
      try {
        applyDirectoryRow(serverId, row, result);
      } catch {
        const invalidEntity = directoryEntityForRow(row);
        if (invalidEntity) invalidEntities.add(invalidEntity);
        invalidRows.push(row);
      }
    }
    if (result.checkpoint && invalidEntities.size > 0) {
      result.checkpoint = { ...result.checkpoint };
      for (const entity of invalidEntities) delete result.checkpoint[entity];
    }
    const { fullAgents, record, ...read } = result;
    const vouched = vouchedRowKinds(record, rows);
    // An invalid agent row is not complete, so it also rules a resume out.
    const agentResume = vouched.has("agent")
      ? resumableAgents(rows, fullAgents, record!)
      : undefined;
    // Cursors describe the rows they were written with; rows that changed apart from them, or
    // were stored by an older build, are painted but read again in full.
    const directory = withVouchedCursors(read, vouched, agentResume);
    const unvouchedCursor = Object.entries(DIRECTORY_ENTITY_KINDS).some(
      ([entity, kind]) =>
        vouched.has("checkpoint") &&
        !vouched.has(kind) &&
        read.checkpoint?.[entity as keyof DirectoryCheckpoint],
    );
    if (invalidRows.length > 0 || unvouchedCursor) {
      await this.repairInvalidDirectoryRows(serverId, rows, invalidRows, directory, record);
    }
    return directory;
  }

  async readTimeline(serverId: string, agentId: string): Promise<CachedTimeline | undefined> {
    const rows = await this.readRows(serverId, ["timeline"], [agentId]);
    const row = rows[0];
    if (!row) return undefined;
    try {
      const stored = parseStoredPayload(StoredTimelineSchema, row.payload);
      if (stored.agentId !== agentId) return undefined;
      return deserializeTimeline(stored) ?? undefined;
    } catch {
      await this.deleteInvalidRow(row);
      return undefined;
    }
  }

  private async readRows(
    serverId: string,
    kinds: readonly ReplicaRowKind[],
    ids?: readonly string[],
  ): Promise<ReplicaRow[]> {
    if (!this.activeServerIds.has(serverId)) return [];
    try {
      await this.prepareStore();
      while (this.activeServerIds.has(serverId)) {
        // A read may only answer from rows the store already holds, so it waits for this host's
        // accepted commits to land. A store that rejects them will keep rejecting them: fail closed
        // rather than re-attempt the write on every pass. A write rejected for another host leaves
        // this host's stored rows readable.
        const read: ReplicaRead = { serverId, kinds, ids, invalidated: false };
        this.activeReads.add(read);
        try {
          if (!(await this.syncPending()) && this.hasPendingHostChanges(serverId)) return [];
          if (read.invalidated || this.hasPendingReadChanges(read)) continue;
          const rows = await this.rowStore.read(serverId, kinds, ids);
          if (
            this.activeServerIds.has(serverId) &&
            !read.invalidated &&
            !this.hasPendingReadChanges(read)
          ) {
            return rows;
          }
        } finally {
          this.activeReads.delete(read);
        }
      }
      return [];
    } catch {
      return [];
    }
  }

  private async deleteInvalidRow(row: ReplicaRow): Promise<void> {
    if (directoryEntityForRow(row)) {
      // A directory read repairs the row with its cursor and keeps the directory record in step.
      await this.readDirectory(row.serverId);
      return;
    }
    const changes = { upserts: [], deletes: [row] } satisfies ReplicaRowChanges;
    await this.queueOperation(() => this.applyTracked(changes));
  }

  /**
   * Deletes the invalid rows a directory read found and rewrites the checkpoint without the
   * cursors it could not keep. When the directory record vouched for the rows read, it is
   * rewritten for the rows this leaves, so the kept cursors stay vouched for; otherwise it is
   * deleted.
   */
  private async repairInvalidDirectoryRows(
    serverId: string,
    rows: readonly ReplicaRow[],
    invalidRows: ReplicaRow[],
    directory: CachedDirectory,
    record: StoredDirectoryRecord | undefined,
  ): Promise<void> {
    const checkpointWasInvalid = invalidRows.some(
      (row) => row.kind === "checkpoint" && row.id === REPLICA_SINGLETON_ROW_ID,
    );
    const upserts: ReplicaRow[] =
      directory.checkpoint !== undefined && !checkpointWasInvalid
        ? [
            {
              serverId,
              kind: "checkpoint",
              id: REPLICA_SINGLETON_ROW_ID,
              payload: JSON.stringify(serializeDirectoryCheckpoint(directory.checkpoint)),
            },
          ]
        : [];
    const deletes: ReplicaRowKey[] = [...invalidRows];
    const recordKey = { serverId, kind: "checkpoint" as const, id: DIRECTORY_RECORD_ROW_ID };
    if (record && vouchedRowKinds(record, rows).has("checkpoint")) {
      const removed = new Set([...deletes, ...upserts].map(rowKey));
      const remaining = [...rows.filter((row) => !removed.has(rowKey(row))), ...upserts];
      const next: StoredDirectoryRecord = {
        version: 1,
        rows: storedRowsDigest(remaining),
        ...(directory.agentResume ? { agents: directory.agentResume.cursor } : {}),
      };
      upserts.push({ ...recordKey, payload: JSON.stringify(next) });
    } else if (rows.some(isDirectoryRecord)) {
      deletes.push(recordKey);
    }
    const changes: ReplicaRowChanges = { deletes, upserts };
    await this.queueOperation(() => this.applyTracked(changes));
  }

  commitDirectoryMutations(
    serverId: string,
    mutations: readonly DirectoryReplicaMutation[],
    checkpoint?: DirectoryCheckpoint,
  ): void {
    if (!this.activeServerIds.has(serverId)) return;
    // A host that is not vouched for takes directory changes only over a baseline queued or being
    // written for it, which the record then stores with the agent cursor these changes moved.
    if (
      this.invalidatedHosts.has(serverId) &&
      !this.pendingBaselines.has(serverId) &&
      !this.baselinesInFlight.has(serverId)
    ) {
      return;
    }
    const resume = this.agentResumes.get(serverId);
    for (const mutation of mutations) {
      if (resume && mutation.kind === "agent") {
        if (mutation.type === "delete") resume.agentIds.delete(mutation.id);
        else resume.agentIds.add(mutation.id);
      }
      if (mutation.type === "delete") {
        this.queueEntityDelete(serverId, mutation.kind, mutation.id);
      } else {
        this.queueUpsert({
          serverId,
          kind: mutation.kind,
          id: mutation.id,
          value: mutation.value,
        } as StructuredReplicaUpsert);
      }
    }
    if (checkpoint) {
      this.queueUpsert({
        serverId,
        kind: "checkpoint",
        id: REPLICA_SINGLETON_ROW_ID,
        value: checkpoint,
      });
    }
    this.schedulePersist();
  }

  replaceDirectoryBaseline(serverId: string, directory: CachedDirectory): void {
    if (!this.activeServerIds.has(serverId)) return;
    this.invalidateHostReads(serverId, ["agent", "workspace", "project", "checkpoint"]);
    // Replacing the directory must not discard independently accepted timeline changes.
    for (const [key, row] of this.pendingUpserts) {
      if (row.serverId === serverId && row.kind !== "timeline") this.pendingUpserts.delete(key);
    }
    for (const [key, row] of this.pendingDeletes) {
      if (row.serverId === serverId && row.kind !== "timeline") this.pendingDeletes.delete(key);
    }
    this.pendingBaselines.add(serverId);
    // The baseline deletes every other agent row, so a kept cursor now covers only these.
    const resume = this.agentResumes.get(serverId);
    if (resume) resume.agentIds = new Set(directory.agents.keys());
    for (const [id, value] of directory.agents) {
      this.queueUpsert({ serverId, kind: "agent", id, value });
    }
    for (const [id, value] of directory.workspaces) {
      this.queueUpsert({ serverId, kind: "workspace", id, value });
    }
    for (const [id, value] of directory.projects) {
      this.queueUpsert({ serverId, kind: "project", id, value });
    }
    if (directory.checkpoint) {
      this.queueUpsert({
        serverId,
        kind: "checkpoint",
        id: REPLICA_SINGLETON_ROW_ID,
        value: directory.checkpoint,
      });
    }
    this.schedulePersist();
  }

  /**
   * Saves the agent cursor with the agent rows already committed for this host, in the same
   * transaction: `agentIds` are the agents it covers, and any other stored agent row is deleted
   * with it. Null removes it, so the next load reads every agent.
   */
  setAgentResume(
    serverId: string,
    cursor: DirectoryCursor | null,
    agentIds: Iterable<string> = [],
  ): void {
    if (!this.activeServerIds.has(serverId)) return;
    if (cursor) this.agentResumes.set(serverId, { cursor, agentIds: new Set(agentIds) });
    else this.agentResumes.delete(serverId);
    this.invalidateHostReads(serverId, ["agent", "checkpoint"]);
    this.pendingAgentResumes.add(serverId);
    this.schedulePersist();
  }

  /**
   * Keeps the timelines of the chats `list` names, those a host's viewer holds in memory, until
   * every other timeline is evicted. Returns what stops it.
   */
  trackTimelinesInUse(serverId: string, list: () => Iterable<string>): () => void {
    this.timelinesInUse.set(serverId, list);
    return () => {
      if (this.timelinesInUse.get(serverId) === list) this.timelinesInUse.delete(serverId);
    };
  }

  commitTimeline(serverId: string, agentId: string, timeline: CachedTimeline): void {
    if (!this.activeServerIds.has(serverId)) return;
    if (timeline.agentId !== agentId) throw new Error("Timeline cache key does not match payload");
    this.queueUpsert({ serverId, kind: "timeline", id: agentId, value: timeline });
    this.schedulePersist();
  }

  setHosts(serverIds: Iterable<string>): void {
    const next = new Set(serverIds);
    const removed = [...this.activeServerIds].filter((serverId) => !next.has(serverId));
    const added = [...next].filter((serverId) => !this.activeServerIds.has(serverId));
    for (const serverId of [...removed, ...added]) this.invalidateHostReads(serverId);
    this.activeServerIds.clear();
    for (const serverId of next) this.activeServerIds.add(serverId);
    for (const serverId of removed) {
      this.recordHostMove(serverId, null);
      this.removeStoredHost(serverId);
      this.dropPendingHostChanges(serverId);
      this.agentResumes.delete(serverId);
      this.invalidatedHosts.delete(serverId);
      this.unvouchedHosts.delete(serverId);
      this.queueOperation(() => this.rowStore.deleteHost(serverId));
    }
  }

  reconcileServerId(oldServerId: string, newServerId: string): void {
    this.recordHostMove(oldServerId, newServerId);
    this.invalidateHostReads(oldServerId);
    this.invalidateHostReads(newServerId);
    const rows = this.storedRows.get(oldServerId);
    if (rows) {
      const newRows = this.storedRows.get(newServerId) ?? new Map<string, StoredRowEntry>();
      this.totalBytes -=
        (this.hostBytes.get(oldServerId) ?? 0) + (this.hostBytes.get(newServerId) ?? 0);
      this.storedRows.delete(oldServerId);
      for (const [key, row] of rows) newRows.set(key, row);
      this.storedRows.set(newServerId, newRows);
      const bytes = sumRowBytes(newRows.values());
      this.hostBytes.delete(oldServerId);
      this.hostBytes.set(newServerId, bytes);
      this.totalBytes += bytes;
      this.hostWriteOrder.delete(oldServerId);
      this.touchHost(newServerId);
    }
    this.renamePendingHostChanges(oldServerId, newServerId);
    const resume = this.agentResumes.get(oldServerId);
    this.agentResumes.delete(oldServerId);
    if (resume) this.agentResumes.set(newServerId, resume);
    if (this.activeServerIds.delete(oldServerId)) this.activeServerIds.add(newServerId);
    this.queueOperation(() => this.rowStore.renameHost(oldServerId, newServerId));
  }

  async flush(): Promise<void> {
    await this.syncPending();
  }

  /** Resolves to whether every pending change reached the store. */
  private async syncPending(): Promise<boolean> {
    const persisted = await this.persist();
    await this.writeQueue.catch(() => undefined);
    return persisted;
  }

  private async flushPending(): Promise<void> {
    await this.persist();
  }

  private async persist(): Promise<boolean> {
    if (this.persistTimer) {
      clearTimeout(this.persistTimer);
      this.persistTimer = null;
    }
    if (!this.hasPendingChanges()) return true;
    const write = this.writeQueue
      .catch(() => undefined)
      .then(async () => {
        const pending = this.drainPendingChanges();
        this.baselinesInFlight = new Set(pending.baselines);
        const moves = this.trackHostMoves();
        const unvouched = new Set<string>();
        try {
          await this.prepareStore();
          // An index loaded for this write is the store as it is; a kept one may have drifted.
          const indexLoaded = this.storedIndexPromise !== null;
          await this.ensureStoredIndex();
          for (const serverId of this.unvouchedHosts) unvouched.add(serverId);
          this.unvouchedHosts.clear();
          if (indexLoaded) await this.verifyStoredDirectories(pending, moves, unvouched);
          this.dropInvalidatedDirectoryChanges(pending);
          const changes = this.materializePendingChanges(pending);
          for (const serverId of unvouched) {
            if (!this.activeServerIds.has(serverId) || pending.baselines.has(serverId)) continue;
            for (const id of [REPLICA_SINGLETON_ROW_ID, DIRECTORY_RECORD_ROW_ID]) {
              changes.deletes.push({ serverId, kind: "checkpoint", id });
            }
          }
          this.appendDirectoryRecords(changes, pending);
          const {
            changes: boundedChanges,
            evictions,
            evicted,
          } = await this.fitChangesToBudget(changes);
          // Unchanged refreshes still participate in the budget and bookkeeping. Deduplicate only
          // the physical write after fitting the full logical changes.
          const upserts = boundedChanges.upserts.filter((row) => {
            const stored = this.storedRows.get(row.serverId)?.get(rowKey(row));
            const digest = rowDigest(row);
            return stored?.bytes !== digest.bytes || stored.hash !== digest.hash;
          });
          // Evicted rows leave in the same transaction, so a reader sees each one whole or absent.
          const deletes = [...boundedChanges.deletes, ...evictions];
          if (upserts.length > 0 || deletes.length > 0) {
            await this.rowStore.apply({ upserts, deletes });
          }
          this.applyStoredChanges(remapHostChanges(boundedChanges, moves));
          this.forgetStoredRows(
            remapHostChanges({ upserts: [], deletes: evictions }, moves).deletes,
          );
          for (const serverId of pending.baselines) {
            if (!evicted.has(serverId) && !moves.has(serverId)) {
              this.invalidatedHosts.delete(serverId);
            }
          }
        } catch {
          for (const serverId of unvouched) {
            if (this.activeServerIds.has(serverId)) this.unvouchedHosts.add(serverId);
          }
          this.restorePendingChanges(pending, moves);
          if (this.hasPendingChanges()) this.schedulePersist();
          return false;
        } finally {
          this.baselinesInFlight = new Set();
          this.hostMoves.delete(moves);
        }
        return true;
      });
    // The queue only sequences writes; every consumer decides for itself what a failure means.
    this.writeQueue = write.then(
      () => undefined,
      () => undefined,
    );
    return write;
  }

  private queueEntityDelete(serverId: string, kind: ReplicaRowKind, id: string): void {
    this.queueDelete({ serverId, kind, id });
  }

  private queueUpsert(row: StructuredReplicaUpsert): void {
    this.invalidateRowReads(row);
    const key = pendingRowKey(row);
    this.pendingDeletes.delete(key);
    this.pendingUpserts.set(key, row);
  }

  private queueDelete(key: ReplicaRowKey): void {
    this.invalidateRowReads(key);
    const pendingKey = pendingRowKey(key);
    this.pendingUpserts.delete(pendingKey);
    this.pendingDeletes.set(pendingKey, key);
  }

  private hasPendingChanges(): boolean {
    return (
      this.pendingUpserts.size > 0 ||
      this.pendingDeletes.size > 0 ||
      this.pendingBaselines.size > 0 ||
      this.pendingAgentResumes.size > 0
    );
  }

  private hasPendingReadChanges(read: ReplicaRead): boolean {
    if (
      (this.pendingBaselines.has(read.serverId) || this.pendingAgentResumes.has(read.serverId)) &&
      read.kinds.some((kind) => kind !== "timeline")
    ) {
      return true;
    }
    return (
      [...this.pendingUpserts.values()].some((row) => matchesReplicaRead(read, row)) ||
      [...this.pendingDeletes.values()].some((row) => matchesReplicaRead(read, row))
    );
  }

  private invalidateRowReads(row: ReplicaRowKey): void {
    for (const read of this.activeReads) {
      if (matchesReplicaRead(read, row)) read.invalidated = true;
    }
  }

  private invalidateHostReads(serverId: string, kinds?: readonly ReplicaRowKind[]): void {
    for (const read of this.activeReads) {
      if (
        read.serverId === serverId &&
        (!kinds || kinds.some((kind) => read.kinds.includes(kind)))
      ) {
        read.invalidated = true;
      }
    }
  }

  private hasPendingHostChanges(serverId: string): boolean {
    if (this.pendingBaselines.has(serverId) || this.pendingAgentResumes.has(serverId)) return true;
    for (const row of this.pendingUpserts.values()) {
      if (row.serverId === serverId) return true;
    }
    for (const row of this.pendingDeletes.values()) {
      if (row.serverId === serverId) return true;
    }
    return false;
  }

  private drainPendingChanges(): PendingReplicaChanges {
    const changes = {
      upserts: [...this.pendingUpserts.values()],
      deletes: [...this.pendingDeletes.values()],
      baselines: this.pendingBaselines,
      agentResumes: this.pendingAgentResumes,
      resumes: new Map(
        [...this.agentResumes].map(([serverId, resume]) => [
          serverId,
          { cursor: resume.cursor, agentIds: new Set(resume.agentIds) },
        ]),
      ),
    };
    this.pendingUpserts = new Map();
    this.pendingDeletes = new Map();
    this.pendingBaselines = new Set();
    this.pendingAgentResumes = new Set();
    return changes;
  }

  private materializePendingChanges(pending: PendingReplicaChanges): ReplicaRowChanges {
    const deletes = new Map(pending.deletes.map((row) => [pendingRowKey(row), row]));
    const upserts: ReplicaRow[] = [];
    for (const upsert of pending.upserts) {
      const row = this.materializeUpsert(upsert);
      if (row) upserts.push(row);
      else deletes.set(pendingRowKey(upsert), upsert);
    }
    for (const serverId of pending.baselines) {
      const replacementKeys = new Set(
        upserts.filter((row) => row.serverId === serverId && row.kind !== "timeline").map(rowKey),
      );
      for (const row of this.storedRows.get(serverId)?.values() ?? []) {
        if (row.kind !== "timeline" && !replacementKeys.has(rowKey(row))) {
          const key = { serverId, kind: row.kind, id: row.id };
          deletes.set(pendingRowKey(key), key);
        }
      }
    }
    return { upserts, deletes: [...deletes.values()] };
  }

  private materializeUpsert(upsert: StructuredReplicaUpsert): ReplicaRow | null {
    let value: unknown;
    switch (upsert.kind) {
      case "agent":
        value = serializeAgent(upsert.value);
        break;
      case "workspace":
        value = serializeWorkspace(upsert.value);
        break;
      case "project":
        value = serializeProject(upsert.value);
        break;
      case "timeline": {
        const timeline = serializeTimeline(upsert.value);
        if (!timeline) return null;
        const { serverId, kind, id } = upsert;
        const row = { serverId, kind, id, payload: JSON.stringify(timeline) };
        timelineRecencyCache.set(row, itemRecency(timeline.items.at(-1)));
        return row;
      }
      case "checkpoint":
        value = serializeDirectoryCheckpoint(upsert.value);
        break;
    }
    return {
      serverId: upsert.serverId,
      kind: upsert.kind,
      id: upsert.id,
      payload: JSON.stringify(value),
    };
  }

  /**
   * Rewrites each host's directory record in the transaction that changes its directory rows, with
   * a digest of the rows that transaction leaves and the agent cursor. Stored agent rows the cursor
   * does not cover are deleted with it; if a covered agent has no row, the cursor is dropped.
   */
  private appendDirectoryRecords(changes: ReplicaRowChanges, pending: PendingReplicaChanges): void {
    const serverIds = new Set(pending.agentResumes);
    for (const key of [...changes.upserts, ...changes.deletes]) {
      if (isRecordedDirectoryRow(key)) serverIds.add(key.serverId);
    }
    for (const serverId of serverIds) {
      if (!this.activeServerIds.has(serverId)) continue;
      // A host that is not vouched for writes no directory rows until its next baseline.
      if (this.invalidatedHosts.has(serverId) && !pending.baselines.has(serverId)) continue;
      const recordKey = { serverId, kind: "checkpoint" as const, id: DIRECTORY_RECORD_ROW_ID };
      const withoutKey = (key: ReplicaRowKey) => (row: ReplicaRowKey) =>
        pendingRowKey(row) !== pendingRowKey(key);
      changes.upserts = changes.upserts.filter(withoutKey(recordKey));
      changes.deletes = changes.deletes.filter(withoutKey(recordKey));
      const rows = this.projectDirectoryRows(serverId, changes);
      const resume = pending.resumes.get(serverId);
      if (resume) {
        for (const [key, row] of rows) {
          if (row.kind !== "agent" || resume.agentIds.has(row.id)) continue;
          const agentKey = { serverId, kind: "agent" as const, id: row.id };
          changes.upserts = changes.upserts.filter(withoutKey(agentKey));
          changes.deletes.push(agentKey);
          rows.delete(key);
        }
        if (![...resume.agentIds].every((id) => rows.has(rowKey({ kind: "agent", id })))) {
          pending.resumes.delete(serverId);
          if (this.agentResumes.get(serverId)?.cursor === resume.cursor) {
            this.agentResumes.delete(serverId);
          }
        }
      }
      if (rows.size === 0) {
        if (this.storedRows.get(serverId)?.has(rowKey(recordKey))) changes.deletes.push(recordKey);
        continue;
      }
      const cursor = pending.resumes.get(serverId)?.cursor;
      const record: StoredDirectoryRecord = {
        version: 1,
        rows: directoryRowsDigest(rows.values()),
        ...(cursor ? { agents: cursor } : {}),
      };
      changes.upserts.push({ ...recordKey, payload: JSON.stringify(record) });
    }
  }

  /** The digests of one host's directory rows once `changes` are applied. */
  private projectDirectoryRows(
    serverId: string,
    changes: ReplicaRowChanges,
  ): Map<string, RowDigest & { kind: ReplicaRowKind; id: string }> {
    const rows = new Map<string, RowDigest & { kind: ReplicaRowKind; id: string }>();
    for (const [key, row] of this.storedRows.get(serverId) ?? []) {
      if (isRecordedDirectoryRow(row)) rows.set(key, row);
    }
    for (const key of changes.deletes) {
      if (key.serverId === serverId) rows.delete(rowKey(key));
    }
    for (const row of changes.upserts) {
      if (row.serverId === serverId && isRecordedDirectoryRow(row)) {
        rows.set(rowKey(row), { kind: row.kind, id: row.id, ...rowDigest(row) });
      }
    }
    return rows;
  }

  /**
   * Before a write changes a host's directory rows, checks that the store still holds the
   * directory record this cache last wrote or loaded. If another tab rewrote or deleted them, the
   * host's index is read again and, unless this write replaces its whole directory, the host is
   * not vouched for until its next baseline: its pending directory changes are dropped and its
   * cursors deleted, as after a wipe.
   */
  private async verifyStoredDirectories(
    pending: PendingReplicaChanges,
    moves: ReadonlyMap<string, string | null>,
    unvouched: Set<string>,
  ): Promise<void> {
    const serverIds = new Set([...pending.baselines, ...pending.agentResumes]);
    for (const key of [...pending.upserts, ...pending.deletes]) {
      if (isRecordedDirectoryRow(key)) serverIds.add(key.serverId);
    }
    for (const serverId of serverIds) {
      if (this.invalidatedHosts.has(serverId) && !pending.baselines.has(serverId)) continue;
      const recordKey = { kind: "checkpoint" as const, id: DIRECTORY_RECORD_ROW_ID };
      const stored = (await this.rowStore.read(serverId, ["checkpoint"], [recordKey.id]))[0];
      if (!this.activeServerIds.has(serverId) || moves.has(serverId)) continue;
      const indexed = this.storedRows.get(serverId)?.get(rowKey(recordKey));
      const digest = stored ? digestPayload(stored.payload) : undefined;
      if (digest?.bytes === indexed?.bytes && digest?.hash === indexed?.hash) continue;
      const rows = await this.rowStore.read(serverId, [
        "agent",
        "workspace",
        "project",
        "checkpoint",
      ]);
      if (!this.activeServerIds.has(serverId) || moves.has(serverId)) continue;
      this.reloadHostDirectoryIndex(serverId, rows);
      if (pending.baselines.has(serverId)) continue;
      this.invalidatedHosts.add(serverId);
      this.agentResumes.delete(serverId);
      pending.resumes.delete(serverId);
      unvouched.add(serverId);
    }
  }

  /** Replaces one host's indexed directory rows with those the store holds. */
  private reloadHostDirectoryIndex(serverId: string, rows: readonly ReplicaRow[]): void {
    const entries = new Map(this.storedRows.get(serverId));
    for (const [key, entry] of entries) if (entry.kind !== "timeline") entries.delete(key);
    for (const row of rows) {
      entries.set(rowKey(row), storedRowEntry(row, digestPayload(row.payload)));
    }
    this.removeStoredHost(serverId);
    if (entries.size === 0) return;
    const bytes = sumRowBytes(entries.values());
    this.storedRows.set(serverId, entries);
    this.hostBytes.set(serverId, bytes);
    this.totalBytes += bytes;
    this.touchHost(serverId);
  }

  /**
   * Leaves out the directory changes of hosts that are not vouched for, such as those wiped while
   * the changes were queued: only a baseline writes their directory again.
   */
  private dropInvalidatedDirectoryChanges(pending: PendingReplicaChanges): void {
    const dropped = (key: ReplicaRowKey) =>
      key.kind !== "timeline" &&
      this.invalidatedHosts.has(key.serverId) &&
      !pending.baselines.has(key.serverId);
    pending.upserts = pending.upserts.filter((row) => !dropped(row));
    pending.deletes = pending.deletes.filter((key) => !dropped(key));
  }

  private trackHostMoves(): Map<string, string | null> {
    const moves = new Map<string, string | null>();
    this.hostMoves.add(moves);
    return moves;
  }

  private recordHostMove(from: string, to: string | null): void {
    for (const moves of this.hostMoves) {
      for (const [origin, current] of moves) if (current === from) moves.set(origin, to);
      if (!moves.has(from)) moves.set(from, to);
    }
  }

  private async applyTracked(changes: ReplicaRowChanges): Promise<void> {
    const moves = this.trackHostMoves();
    try {
      await this.rowStore.apply(changes);
      this.applyStoredChanges(remapHostChanges(changes, moves));
    } finally {
      this.hostMoves.delete(moves);
    }
  }

  private restorePendingChanges(
    changes: PendingReplicaChanges,
    moves: ReadonlyMap<string, string | null>,
  ): void {
    // A host removed or renamed while the write ran dropped its queued changes with it.
    const restores = (serverId: string) =>
      this.activeServerIds.has(serverId) && !moves.has(serverId);
    // A baseline queued while the write ran replaces the directory rows it carried, as
    // `replaceDirectoryBaseline` replaces queued ones; their timelines still go back.
    const replaced = new Set(this.pendingBaselines);
    const restoresRow = (key: ReplicaRowKey) =>
      restores(key.serverId) &&
      (key.kind === "timeline" || !replaced.has(key.serverId)) &&
      !this.pendingUpserts.has(pendingRowKey(key)) &&
      !this.pendingDeletes.has(pendingRowKey(key));
    for (const serverId of changes.baselines) {
      if (restores(serverId)) this.pendingBaselines.add(serverId);
    }
    for (const serverId of changes.agentResumes) {
      if (restores(serverId)) this.pendingAgentResumes.add(serverId);
    }
    for (const key of changes.deletes) {
      if (restoresRow(key)) this.queueDelete(key);
    }
    for (const row of changes.upserts) {
      if (restoresRow(row)) this.queueUpsert(row);
    }
  }

  private applyStoredChanges(changes: ReplicaRowChanges): void {
    const touchedServerIds = new Set<string>();
    for (const key of changes.deletes) {
      const rows = this.storedRows.get(key.serverId);
      const previous = rows?.get(rowKey(key));
      if (previous) {
        rows?.delete(rowKey(key));
        this.adjustHostBytes(key.serverId, -previous.bytes);
      }
      touchedServerIds.add(key.serverId);
    }
    for (const row of changes.upserts) {
      const rows = this.storedRows.get(row.serverId) ?? new Map<string, StoredRowEntry>();
      const previous = rows.get(rowKey(row));
      const entry = storedRowEntry(row, rowDigest(row));
      rows.set(rowKey(row), entry);
      this.storedRows.set(row.serverId, rows);
      this.adjustHostBytes(row.serverId, entry.bytes - (previous?.bytes ?? 0));
      touchedServerIds.add(row.serverId);
    }
    for (const serverId of touchedServerIds) {
      if ((this.storedRows.get(serverId)?.size ?? 0) === 0) {
        this.removeStoredHost(serverId);
      } else {
        this.touchHost(serverId);
      }
    }
  }

  /** Drops evicted rows from the index without counting their hosts as recently written. */
  private forgetStoredRows(keys: readonly ReplicaRowKey[]): void {
    for (const key of keys) {
      const rows = this.storedRows.get(key.serverId);
      const previous = rows?.get(rowKey(key));
      if (!rows || !previous) continue;
      rows.delete(rowKey(key));
      this.adjustHostBytes(key.serverId, -previous.bytes);
      if (rows.size === 0) this.removeStoredHost(key.serverId);
    }
  }

  private adjustHostBytes(serverId: string, delta: number): void {
    this.hostBytes.set(serverId, (this.hostBytes.get(serverId) ?? 0) + delta);
    this.totalBytes += delta;
  }

  private touchHost(serverId: string): void {
    this.hostWriteOrder.delete(serverId);
    this.hostWriteOrder.set(serverId, true);
  }

  private async fitChangesToBudget(changes: ReplicaRowChanges): Promise<{
    changes: ReplicaRowChanges;
    evictions: ReplicaRowKey[];
    evicted: Set<string>;
  }> {
    const touchedServerIds = new Set<string>();
    for (const key of changes.deletes) touchedServerIds.add(key.serverId);
    for (const row of changes.upserts) touchedServerIds.add(row.serverId);

    const projectedRows = new Map<string, Map<string, StoredRowEntry>>();
    const projectedBytes = new Map(this.hostBytes);
    for (const serverId of touchedServerIds) {
      projectedRows.set(serverId, new Map(this.storedRows.get(serverId)));
    }
    for (const key of changes.deletes) {
      projectedRows.get(key.serverId)?.delete(rowKey(key));
    }
    for (const row of changes.upserts) {
      projectedRows.get(row.serverId)?.set(rowKey(row), storedRowEntry(row, rowDigest(row)));
    }
    for (const [serverId, rows] of projectedRows) {
      projectedBytes.set(serverId, sumRowBytes(rows.values()));
    }

    let projectedTotal = [...projectedBytes.values()].reduce((sum, bytes) => sum + bytes, 0);
    const evictedTimelines = new Map<string, ReplicaRowKey>();
    if (projectedTotal > this.maxBytes) {
      projectedTotal = this.evictOldestTimelines(
        projectedRows,
        projectedBytes,
        projectedTotal,
        evictedTimelines,
      );
    }

    // Directory rows and their checkpoint are only coherent together, so a host that still does
    // not fit is wiped whole as a last resort: hosts not being written first, oldest first.
    const writeOrder = [...this.hostWriteOrder.keys()].filter(
      (serverId) => !touchedServerIds.has(serverId),
    );
    writeOrder.push(...touchedServerIds);
    const evicted = new Set<string>();
    while (projectedTotal > this.maxBytes) {
      const serverId = writeOrder.shift();
      if (serverId === undefined) break;
      const bytes = projectedBytes.get(serverId) ?? 0;
      projectedTotal -= bytes;
      projectedBytes.delete(serverId);
      evicted.add(serverId);
      this.invalidatedHosts.add(serverId);
      // A baseline queued since this write began replaces the host whole, so its queued changes
      // stay: the next write stores them together, or wipes the host again if they do not fit.
      // Changes queued over this write's own baseline stay too: if the write fails, they go back
      // over it; otherwise the next write drops them with the host still not vouched for.
      if (!this.pendingBaselines.has(serverId) && !this.baselinesInFlight.has(serverId)) {
        this.dropPendingDirectoryChanges(serverId);
      }
      if (this.storedRows.has(serverId)) await this.rowStore.deleteHost(serverId);
      this.removeStoredHost(serverId);
    }

    return {
      changes: {
        upserts: changes.upserts.filter(
          (row) => !evicted.has(row.serverId) && !evictedTimelines.has(pendingRowKey(row)),
        ),
        deletes: changes.deletes.filter((key) => !evicted.has(key.serverId)),
      },
      // A timeline written in this change but never stored needs no delete.
      evictions: [...evictedTimelines.values()].filter(
        (key) => !evicted.has(key.serverId) && this.storedRows.get(key.serverId)?.has(rowKey(key)),
      ),
      evicted,
    };
  }

  /**
   * Evicts timelines, least recently active first, from any host until the projection fits:
   * a missing timeline only costs that chat a fetch, while a host's directory keeps its next
   * load warm. Returns the projected total that remains.
   */
  private evictOldestTimelines(
    projectedRows: ReadonlyMap<string, ReadonlyMap<string, StoredRowEntry>>,
    projectedBytes: Map<string, number>,
    projectedTotal: number,
    evictedTimelines: Map<string, ReplicaRowKey>,
  ): number {
    const timelines: Array<{ serverId: string; row: StoredRowEntry; spared: number }> = [];
    const reads = [...this.activeReads];
    for (const serverId of projectedBytes.keys()) {
      const rows = projectedRows.get(serverId) ?? this.storedRows.get(serverId);
      const inUse = new Set(this.timelinesInUse.get(serverId)?.() ?? []);
      for (const row of rows?.values() ?? []) {
        if (row.kind !== "timeline") continue;
        const key = { serverId, kind: row.kind, id: row.id };
        const reading = reads.some((read) => matchesReplicaRead(read, key));
        const spared = 2 * Number(reading) + Number(!reading && inUse.has(row.id));
        timelines.push({ serverId, row, spared });
      }
    }
    // A timeline a read is waiting for goes last, since the read flushes this write first and needs
    // its row now. Before it goes a chat on screen or held in memory, which may have been last
    // active long ago but needs its row only after a reload. Ties rank by key, so the order
    // depends only on what the rows hold.
    timelines.sort(
      (left, right) =>
        left.spared - right.spared ||
        left.row.recency - right.row.recency ||
        compareIds(left.serverId, right.serverId) ||
        compareIds(left.row.id, right.row.id),
    );
    let total = projectedTotal;
    for (const { serverId, row } of timelines) {
      if (total <= this.maxBytes) break;
      total -= row.bytes;
      projectedBytes.set(serverId, (projectedBytes.get(serverId) ?? 0) - row.bytes);
      const key = { serverId, kind: row.kind, id: row.id };
      evictedTimelines.set(pendingRowKey(key), key);
    }
    return total;
  }

  private removeStoredHost(serverId: string): void {
    this.totalBytes -= this.hostBytes.get(serverId) ?? 0;
    this.storedRows.delete(serverId);
    this.hostBytes.delete(serverId);
    this.hostWriteOrder.delete(serverId);
  }

  private dropPendingHostChanges(serverId: string): void {
    this.pendingBaselines.delete(serverId);
    this.pendingAgentResumes.delete(serverId);
    for (const [key, row] of this.pendingUpserts) {
      if (row.serverId === serverId) this.pendingUpserts.delete(key);
    }
    for (const [key, row] of this.pendingDeletes) {
      if (row.serverId === serverId) this.pendingDeletes.delete(key);
    }
  }

  /** Drops a host's queued directory changes, keeping its timelines. */
  private dropPendingDirectoryChanges(serverId: string): void {
    this.pendingAgentResumes.delete(serverId);
    for (const [key, row] of this.pendingUpserts) {
      if (row.serverId === serverId && row.kind !== "timeline") this.pendingUpserts.delete(key);
    }
    for (const [key, row] of this.pendingDeletes) {
      if (row.serverId === serverId && row.kind !== "timeline") this.pendingDeletes.delete(key);
    }
  }

  private renamePendingHostChanges(oldServerId: string, newServerId: string): void {
    const changes = this.drainPendingChanges();
    for (const key of changes.deletes) {
      this.queueDelete(key.serverId === oldServerId ? { ...key, serverId: newServerId } : key);
    }
    for (const row of changes.upserts) {
      this.queueUpsert(row.serverId === oldServerId ? { ...row, serverId: newServerId } : row);
    }
    for (const serverId of changes.baselines) {
      this.pendingBaselines.add(serverId === oldServerId ? newServerId : serverId);
    }
    for (const serverId of changes.agentResumes) {
      this.pendingAgentResumes.add(serverId === oldServerId ? newServerId : serverId);
    }
    if (this.invalidatedHosts.delete(oldServerId)) this.invalidatedHosts.add(newServerId);
    if (this.unvouchedHosts.delete(oldServerId)) this.unvouchedHosts.add(newServerId);
  }

  private prepareStore(): Promise<void> {
    this.preparePromise ??= (async () => {
      await this.rowStore.open();
      // COMPAT(replica-blob-cache): remove after 2026-11
      await this.clearLegacyCache().catch(() => undefined);
    })();
    return this.preparePromise;
  }

  private ensureStoredIndex(): Promise<void> {
    this.storedIndexPromise ??= this.rowStore.readAll().then(async (hosts) => {
      this.storedRows.clear();
      this.hostBytes.clear();
      this.hostWriteOrder.clear();
      this.totalBytes = 0;
      for (const host of hosts) {
        if (!this.activeServerIds.has(host.serverId)) {
          await this.rowStore.deleteHost(host.serverId);
          continue;
        }
        // Keep only each row's digest; the payloads loaded here are released after counting.
        // Cursors stored over rows no record vouches for are not trusted, nor written again.
        if (!directoryRecordMatches(host.rows)) {
          this.invalidatedHosts.add(host.serverId);
          this.unvouchedHosts.add(host.serverId);
        }
        const rows = new Map<string, StoredRowEntry>();
        for (const row of host.rows) {
          rows.set(rowKey(row), storedRowEntry(row, digestPayload(row.payload)));
        }
        const bytes = sumRowBytes(rows.values());
        this.storedRows.set(host.serverId, rows);
        this.hostBytes.set(host.serverId, bytes);
        this.totalBytes += bytes;
        this.touchHost(host.serverId);
      }
      return undefined;
    });
    return this.storedIndexPromise;
  }

  private queueOperation(operation: () => Promise<void>): Promise<void> {
    this.writeQueue = this.writeQueue
      .catch(() => undefined)
      .then(async () => {
        await this.prepareStore();
        await operation();
        return undefined;
      })
      .catch(() => undefined);
    return this.writeQueue;
  }

  private schedulePersist(): void {
    if (this.persistTimer) return;
    this.persistTimer = setTimeout(() => {
      this.persistTimer = null;
      void this.flushPending();
    }, PERSIST_DELAY_MS);
  }
}
