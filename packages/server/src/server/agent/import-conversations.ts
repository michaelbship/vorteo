import type { Logger } from "pino";
import type {
  AgentImportConversationPayload,
  AgentImportConversationResultPayload,
  AgentImportConversationsRequestMessage,
  AgentImportPlacementPayload,
  AgentImportProjectChangePayload,
} from "@getpaseo/protocol/messages";
import { getParentAgentIdFromLabels } from "@getpaseo/protocol/agent-labels";
import type { AgentManager, ManagedImportableProviderSession } from "./agent-manager.js";
import type { AgentStorage, StoredAgentRecord } from "./agent-storage.js";
import {
  importProviderSession,
  isMetadataGenerationSession,
  type ImportSessionAgentManager,
} from "./import-sessions.js";
import type {
  ImportPlacement,
  WorkspaceProvisioningService,
} from "../session/workspace-provisioning/workspace-provisioning-service.js";
import type { PersistedWorkspaceRecord, WorkspaceRegistry } from "../workspace-registry.js";
import { createRealpathAwarePathMatcher } from "../../utils/path.js";

/**
 * Batch import of conversations the daemon's providers can already see on this
 * machine. Finding and the dry run only read; the real run imports one
 * conversation at a time through `importProviderSession`, the same path a single
 * import takes, and then re-reads each thread it created before calling it verified.
 */

/** Each listing provider caps its own scan at 500 sessions; reaching it means more may exist. */
export const CONVERSATION_IMPORT_PROVIDER_CAP = 500;
/** A conversation written this recently may still be open in Claude Code or Codex. */
export const CONVERSATION_IN_USE_WINDOW_MS = 2 * 60 * 1000;

export type ConversationImportStatus =
  | "available"
  | "in_vorteo"
  | "archived_in_vorteo"
  | "in_use"
  | "folder_missing";

export type ConversationImportAgentManager = ImportSessionAgentManager &
  Pick<AgentManager, "listAgents" | "listImportableSessions" | "resolveProviderType">;

export interface ConversationImportDeps {
  agentManager: ConversationImportAgentManager;
  agentStorage: AgentStorage;
  workspaceProvisioning: Pick<
    WorkspaceProvisioningService,
    "runInImportWorkspace" | "describeImportPlacement"
  >;
  workspaceRegistry: Pick<WorkspaceRegistry, "list" | "get">;
  providerLabel: (provider: string) => string;
  isDirectory: (path: string) => Promise<boolean>;
  logger: Logger;
  now?: () => number;
}

export interface FoundConversation {
  session: ManagedImportableProviderSession;
  programId: string;
  status: ConversationImportStatus;
  agentId?: string;
  placement: ImportPlacement;
}

export interface FoundConversations {
  conversations: FoundConversation[];
  limitedProviders: string[];
  providerErrors: Array<{ provider: string; message: string }>;
}

export interface ConversationImportRunResult {
  dryRun: boolean;
  items: AgentImportConversationResultPayload[];
  projects: AgentImportProjectChangePayload[];
  otherProjectCount: number;
  sources: Array<{ programId: string; programLabel: string; count: number }>;
}

export interface ConversationImportRunHooks {
  onItem?: (item: AgentImportConversationResultPayload, completed: number, total: number) => void;
  onWorkspaceCreated?: (workspace: PersistedWorkspaceRecord) => Promise<void>;
}

interface ExistingThread {
  agentId: string;
  archived: boolean;
}

const runningBatches = new WeakMap<ConversationImportAgentManager, Promise<unknown>>();

export async function findImportableConversations(
  deps: ConversationImportDeps,
): Promise<FoundConversations> {
  const listing = await deps.agentManager.listImportableSessions({
    limitPerProvider: CONVERSATION_IMPORT_PROVIDER_CAP,
    scanLimit: CONVERSATION_IMPORT_PROVIDER_CAP,
  });
  const perProvider = new Map<string, number>();
  for (const session of listing.sessions) {
    perProvider.set(session.provider, (perProvider.get(session.provider) ?? 0) + 1);
  }
  const limitedProviders = [...perProvider]
    .filter(([, count]) => count >= CONVERSATION_IMPORT_PROVIDER_CAP)
    .map(([provider]) => provider);

  const existing = await collectExistingThreads(deps);
  const newest = new Map<string, ManagedImportableProviderSession>();
  for (const session of listing.sessions) {
    if (isMetadataGenerationSession(session)) continue;
    const key = conversationKey(programOf(deps, session.provider), session.providerHandleId);
    const kept = newest.get(key);
    // One conversation can sit in two accounts' folders after a carry; the newest copy wins.
    if (!kept || session.lastActivityAt.getTime() > kept.lastActivityAt.getTime()) {
      newest.set(key, session);
    }
  }

  const now = deps.now?.() ?? Date.now();
  const placements = new Map<string, Promise<ImportPlacement>>();
  const directories = new Map<string, Promise<boolean>>();
  const conversations = await Promise.all(
    [...newest].map(async ([key, session]): Promise<FoundConversation> => {
      const programId = programOf(deps, session.provider);
      const placement = memo(placements, session.cwd, () =>
        deps.workspaceProvisioning.describeImportPlacement(session.cwd),
      );
      const thread = existing.get(key);
      let status: ConversationImportStatus;
      if (thread) status = thread.archived ? "archived_in_vorteo" : "in_vorteo";
      else if (!(await memo(directories, session.cwd, () => deps.isDirectory(session.cwd))))
        status = "folder_missing";
      else if (now - session.lastActivityAt.getTime() < CONVERSATION_IN_USE_WINDOW_MS)
        status = "in_use";
      else status = "available";
      const found: FoundConversation = { session, programId, status, placement: await placement };
      if (thread) found.agentId = thread.agentId;
      return found;
    }),
  );
  conversations.sort(
    (left, right) => right.session.lastActivityAt.getTime() - left.session.lastActivityAt.getTime(),
  );
  return { conversations, limitedProviders, providerErrors: listing.providerErrors };
}

export function toConversationPayload(
  deps: Pick<ConversationImportDeps, "providerLabel">,
  found: FoundConversation,
): AgentImportConversationPayload {
  return {
    providerId: found.session.provider,
    providerLabel: deps.providerLabel(found.session.provider),
    programId: found.programId,
    programLabel: deps.providerLabel(found.programId),
    providerHandleId: found.session.providerHandleId,
    cwd: found.session.cwd,
    title: found.session.title,
    lastActivityAt: found.session.lastActivityAt.toISOString(),
    status: found.status,
    ...(found.agentId ? { agentId: found.agentId } : {}),
    placement: toPlacementPayload(found.placement),
  };
}

/**
 * Plans the chosen conversations and, unless this is a dry run, imports them. The
 * folders are read again here, so a choice made on an older listing is re-checked.
 */
export async function importConversations(
  deps: ConversationImportDeps,
  request: Pick<AgentImportConversationsRequestMessage, "conversations" | "dryRun" | "newProjects">,
  hooks: ConversationImportRunHooks = {},
): Promise<ConversationImportRunResult> {
  if (request.dryRun) return planAndRun(deps, request, hooks);
  // One batch at a time, so two runs cannot both decide a conversation is new.
  const previous = runningBatches.get(deps.agentManager) ?? Promise.resolve();
  const run = previous.catch(() => undefined).then(() => planAndRun(deps, request, hooks));
  runningBatches.set(deps.agentManager, run);
  try {
    return await run;
  } finally {
    if (runningBatches.get(deps.agentManager) === run) runningBatches.delete(deps.agentManager);
  }
}

async function planAndRun(
  deps: ConversationImportDeps,
  request: Pick<AgentImportConversationsRequestMessage, "conversations" | "dryRun" | "newProjects">,
  hooks: ConversationImportRunHooks,
): Promise<ConversationImportRunResult> {
  const dryRun = request.dryRun === true;
  const createProjects = request.newProjects !== "skip";
  const found = await findImportableConversations(deps);
  const byKey = new Map(
    found.conversations.map((conversation) => [
      conversationKey(conversation.programId, conversation.session.providerHandleId),
      conversation,
    ]),
  );
  const threadsBefore = await countThreadsByProject(deps);

  const chosen: Array<{ key: string; providerId: string; providerHandleId: string }> = [];
  const seen = new Set<string>();
  for (const selection of request.conversations) {
    const key = conversationKey(programOf(deps, selection.providerId), selection.providerHandleId);
    if (seen.has(key)) continue;
    seen.add(key);
    chosen.push({ key, ...selection });
  }

  const items: AgentImportConversationResultPayload[] = [];
  const planned: Array<{ index: number; conversation: FoundConversation }> = [];
  for (const selection of chosen) {
    const conversation = byKey.get(selection.key);
    if (!conversation) {
      items.push({
        providerId: selection.providerId,
        providerHandleId: selection.providerHandleId,
        programId: programOf(deps, selection.providerId),
        title: null,
        outcome: "skipped",
        reason: "not_found",
      });
      continue;
    }
    const base = baseResult(conversation);
    if (conversation.status !== "available") {
      items.push({ ...base, outcome: "skipped", reason: conversation.status });
      continue;
    }
    if (conversation.placement.kind === "new_project" && !createProjects) {
      items.push({ ...base, outcome: "skipped", reason: "new_project_skipped" });
      continue;
    }
    planned.push({ index: items.length, conversation });
    items.push({ ...base, outcome: "will_import" });
  }

  if (!dryRun) {
    let completed = 0;
    for (const { index, conversation } of planned) {
      items[index] = await importOne(deps, conversation, hooks);
      completed += 1;
      hooks.onItem?.(items[index]!, completed, planned.length);
    }
  }

  const added = planned
    .map(({ index, conversation }) => ({ item: items[index]!, conversation }))
    .filter(({ item }) => (dryRun ? item.outcome === "will_import" : item.outcome === "imported"));
  const projects = summarizeProjects(added, threadsBefore);
  const touched = new Set(projects.map((project) => project.projectId).filter(Boolean));
  const otherProjectCount = [...threadsBefore.keys()].filter((id) => !touched.has(id)).length;
  return {
    dryRun,
    items,
    projects,
    otherProjectCount,
    sources: countSources(deps, found.conversations),
  };
}

async function importOne(
  deps: ConversationImportDeps,
  conversation: FoundConversation,
  hooks: ConversationImportRunHooks,
): Promise<AgentImportConversationResultPayload> {
  const base = baseResult(conversation);
  const { session, programId } = conversation;
  // An earlier conversation in this batch, or a single import, may have taken it since.
  const thread = (await collectExistingThreads(deps)).get(
    conversationKey(programId, session.providerHandleId),
  );
  if (thread) {
    return {
      ...base,
      outcome: "skipped",
      reason: thread.archived ? "archived_in_vorteo" : "in_vorteo",
      agentId: thread.agentId,
    };
  }
  let agentId: string;
  let timelineItems: number;
  let workspaceId: string | undefined;
  try {
    const imported = await importProviderSession({
      request: {
        provider: session.provider,
        providerHandleId: session.providerHandleId,
        cwd: session.cwd,
        requestId: `conversation-import:${session.provider}:${session.providerHandleId}`,
      },
      workspaceProvisioning: deps.workspaceProvisioning,
      agentManager: deps.agentManager,
      agentStorage: deps.agentStorage,
      logger: deps.logger,
    });
    agentId = imported.snapshot.id;
    timelineItems = imported.timelineSize;
    workspaceId = imported.snapshot.workspaceId;
    if (imported.createdWorkspace) await hooks.onWorkspaceCreated?.(imported.createdWorkspace);
  } catch (error) {
    deps.logger.warn(
      { err: error, provider: session.provider, providerHandleId: session.providerHandleId },
      "Conversation import failed",
    );
    return {
      ...base,
      outcome: "failed",
      reason: "import_failed",
      message: error instanceof Error ? error.message : String(error),
    };
  }

  const failedChecks = await verifyImportedThread(deps, conversation, agentId, workspaceId);
  const workspace = workspaceId ? await deps.workspaceRegistry.get(workspaceId) : null;
  const placement: AgentImportPlacementPayload = {
    ...base.placement!,
    ...(workspace ? { projectId: workspace.projectId } : {}),
  };
  return {
    ...base,
    placement,
    agentId,
    timelineItems,
    verified: failedChecks.length === 0,
    ...(failedChecks.length > 0
      ? { outcome: "failed", reason: "not_verified", failedChecks }
      : { outcome: "imported" }),
  };
}

/** Re-reads what the import created. Returns the checks that did not pass. */
async function verifyImportedThread(
  deps: ConversationImportDeps,
  conversation: FoundConversation,
  agentId: string,
  workspaceId: string | undefined,
): Promise<string[]> {
  const { session } = conversation;
  const failed: string[] = [];
  const record = await deps.agentStorage.get(agentId);
  if (!record || record.archivedAt) failed.push("thread_saved");
  const handle = record?.persistence;
  if (
    !record ||
    record.provider !== session.provider ||
    !handle ||
    (handle.sessionId !== session.providerHandleId &&
      handle.nativeHandle !== session.providerHandleId)
  ) {
    failed.push("same_conversation");
  }
  if (!record || !createRealpathAwarePathMatcher(session.cwd)(record.cwd)) {
    failed.push("same_folder");
  }
  const savedWorkspaceId = record?.workspaceId ?? workspaceId;
  const workspace = savedWorkspaceId ? await deps.workspaceRegistry.get(savedWorkspaceId) : null;
  const plannedProjectId = placementProjectId(conversation.placement);
  if (
    !workspace ||
    workspace.archivedAt ||
    (plannedProjectId !== null && workspace.projectId !== plannedProjectId)
  ) {
    failed.push("planned_project");
  }
  if (deps.agentManager.getTimeline(agentId).length === 0) failed.push("history_loaded");
  return failed;
}

function baseResult(conversation: FoundConversation): AgentImportConversationResultPayload {
  return {
    providerId: conversation.session.provider,
    providerHandleId: conversation.session.providerHandleId,
    programId: conversation.programId,
    title: conversation.session.title,
    outcome: "skipped",
    placement: toPlacementPayload(conversation.placement),
    ...(conversation.agentId ? { agentId: conversation.agentId } : {}),
  };
}

function summarizeProjects(
  added: Array<{ item: AgentImportConversationResultPayload; conversation: FoundConversation }>,
  threadsBefore: Map<string, number>,
): AgentImportProjectChangePayload[] {
  const projects = new Map<string, AgentImportProjectChangePayload>();
  for (const { item, conversation } of added) {
    const placement = item.placement ?? toPlacementPayload(conversation.placement);
    const isNew = conversation.placement.kind === "new_project";
    // A new project is known by its folder until the import gives it an id.
    const key =
      placement.projectId ??
      (conversation.placement.kind === "new_project"
        ? `new\0${conversation.placement.rootPath}`
        : "");
    const entry = projects.get(key) ?? {
      projectId: placement.projectId,
      projectName: placement.projectName,
      isNew,
      threadsNow: placement.projectId && !isNew ? (threadsBefore.get(placement.projectId) ?? 0) : 0,
      threadsAdded: 0,
    };
    entry.threadsAdded += 1;
    projects.set(key, entry);
  }
  return [...projects.values()];
}

function countSources(
  deps: Pick<ConversationImportDeps, "providerLabel">,
  conversations: FoundConversation[],
): ConversationImportRunResult["sources"] {
  const counts = new Map<string, number>();
  for (const conversation of conversations) {
    counts.set(conversation.programId, (counts.get(conversation.programId) ?? 0) + 1);
  }
  return [...counts].map(([programId, count]) => ({
    programId,
    programLabel: deps.providerLabel(programId),
    count,
  }));
}

/** Top-level, unarchived threads per project, as the sidebar counts them. */
async function countThreadsByProject(deps: ConversationImportDeps): Promise<Map<string, number>> {
  const workspaces = new Map(
    (await deps.workspaceRegistry.list())
      .filter((workspace) => !workspace.archivedAt)
      .map((workspace) => [workspace.workspaceId, workspace.projectId]),
  );
  const counts = new Map<string, number>();
  for (const record of await deps.agentStorage.list()) {
    if (record.archivedAt || record.internal || getParentAgentIdFromLabels(record.labels)) continue;
    const projectId = record.workspaceId ? workspaces.get(record.workspaceId) : undefined;
    if (!projectId) continue;
    counts.set(projectId, (counts.get(projectId) ?? 0) + 1);
  }
  return counts;
}

/**
 * Vorteo threads by provider family and session, active ones first. A conversation
 * carried to another account keeps its session id, so one program counts once.
 */
async function collectExistingThreads(
  deps: Pick<ConversationImportDeps, "agentManager" | "agentStorage">,
): Promise<Map<string, ExistingThread>> {
  const threads = new Map<string, ExistingThread>();
  const add = (
    provider: string,
    record: Pick<StoredAgentRecord, "id" | "persistence"> & { archived: boolean },
  ) => {
    const handle = record.persistence;
    if (!handle) return;
    const programId = deps.agentManager.resolveProviderType(provider);
    for (const id of [handle.sessionId, handle.nativeHandle]) {
      if (!id) continue;
      const key = conversationKey(programId, id);
      const current = threads.get(key);
      if (current && !current.archived) continue;
      threads.set(key, { agentId: record.id, archived: record.archived });
    }
  };
  const records = await deps.agentStorage.list();
  const archivedIds = new Set(records.filter((record) => record.archivedAt).map((r) => r.id));
  for (const agent of deps.agentManager.listAgents()) {
    if (archivedIds.has(agent.id)) continue;
    add(agent.provider, { id: agent.id, persistence: agent.persistence, archived: false });
  }
  for (const record of records) {
    add(record.provider, {
      id: record.id,
      persistence: record.persistence,
      archived: Boolean(record.archivedAt),
    });
  }
  return threads;
}

function toPlacementPayload(placement: ImportPlacement): AgentImportPlacementPayload {
  if (placement.kind === "new_project") {
    return { projectId: null, projectName: placement.displayName, placement: placement.kind };
  }
  if (placement.kind === "existing_project") {
    return {
      projectId: placement.project.projectId,
      projectName: placement.project.displayName,
      placement: placement.kind,
    };
  }
  return {
    projectId: placement.project?.projectId ?? placement.workspace.projectId,
    projectName:
      placement.project?.displayName ?? placement.workspace.displayName ?? placement.workspace.cwd,
    placement: placement.kind,
  };
}

function placementProjectId(placement: ImportPlacement): string | null {
  if (placement.kind === "new_project") return null;
  if (placement.kind === "existing_project") return placement.project.projectId;
  return placement.project?.projectId ?? placement.workspace.projectId;
}

function programOf(deps: Pick<ConversationImportDeps, "agentManager">, provider: string): string {
  return deps.agentManager.resolveProviderType(provider);
}

function conversationKey(programId: string, providerHandleId: string): string {
  return `${programId}\0${providerHandleId}`;
}

function memo<T>(cache: Map<string, Promise<T>>, key: string, load: () => Promise<T>): Promise<T> {
  let value = cache.get(key);
  if (!value) {
    value = load();
    cache.set(key, value);
  }
  return value;
}
