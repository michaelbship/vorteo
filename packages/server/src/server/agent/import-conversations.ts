import type { Logger } from "pino";
import type {
  AgentImportConversationPayload,
  AgentImportConversationResultPayload,
  AgentImportConversationsRequestMessage,
  AgentImportConversationsResponseMessage,
  AgentImportPlacementPayload,
  AgentImportProjectChangePayload,
} from "@getpaseo/protocol/messages";
import { getParentAgentIdFromLabels } from "@getpaseo/protocol/agent-labels";
import type {
  AgentManager,
  ImportableSessionProviderError,
  ManagedImportableProviderSession,
} from "./agent-manager.js";
import type { AgentStorage } from "./agent-storage.js";
import {
  holdsProviderSession,
  importProviderSession,
  isMetadataGenerationSession,
  type ImportSessionAgentManager,
} from "./import-sessions.js";
import type {
  ImportPlacement,
  WorkspaceProvisioningService,
} from "../session/workspace-provisioning/workspace-provisioning-service.js";
import type {
  PersistedProjectRecord,
  PersistedWorkspaceRecord,
  ProjectRegistry,
  WorkspaceRegistry,
} from "../workspace-registry.js";
import { areEquivalentPaths, createRealpathAwarePathMatcher } from "../../utils/path.js";
import { logicalProjectsPath } from "../projects-folder.js";
import { isPrivateAcceptanceWorkspace } from "./private-acceptance-workspace.js";

/**
 * Batch import of conversations the daemon's providers can already see on this
 * machine. Finding and the dry run only read; the real run imports one
 * conversation at a time through `importProviderSession`, the same path a single
 * import takes, and then re-reads each thread it created before calling it verified.
 */

/** Each listing provider caps its own scan at 500 sessions. */
export const CONVERSATION_IMPORT_PROVIDER_CAP = 500;
/**
 * Unreadable or private sessions are dropped after a provider's scan, so an account
 * that returns this many may have reached the cap; the screen then says "or more".
 */
const CONVERSATION_IMPORT_LIMIT_HINT = CONVERSATION_IMPORT_PROVIDER_CAP * 0.9;
/** One request imports at most this many conversations, so a batch stays bounded. */
export const CONVERSATION_IMPORT_BATCH_LIMIT = 2000;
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
  projectRegistry: Pick<ProjectRegistry, "list" | "get">;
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
  providerErrors: ImportableSessionProviderError[];
}

type ImportConversationsResponsePayload = AgentImportConversationsResponseMessage["payload"];
export type ConversationImportRunResult = Omit<
  ImportConversationsResponsePayload,
  "requestId" | "error"
>;
type ConversationImportRequest = Pick<
  AgentImportConversationsRequestMessage,
  "conversations" | "dryRun" | "newProjects"
>;
type ConversationSelection = ConversationImportRequest["conversations"][number];

export interface ConversationImportRunHooks {
  onItem?: (item: AgentImportConversationResultPayload, completed: number, total: number) => void;
  /** Read before each conversation; once true, the rest come back skipped as "cancelled". */
  shouldStop?: () => boolean;
  onWorkspaceCreated?: (workspace: PersistedWorkspaceRecord) => Promise<void>;
}

export interface ExistingThread {
  agentId: string;
  archived: boolean;
  /** Internal threads count as held but are never named to a client. */
  hidden: boolean;
}

interface PlannedImport {
  index: number;
  conversation: FoundConversation;
}

interface AddedThread {
  item: AgentImportConversationResultPayload;
  conversation: FoundConversation;
}

const runningBatches = new WeakMap<object, Promise<unknown>>();

/**
 * Batches that can still be asked to stop, by the id of the request that started
 * them. Daemon-wide, so a connection that replaced a dropped one can stop a batch.
 */
const stopFlags = new Map<string, { stop: boolean }>();

/** How often a client that understands keep-alives hears that a run is still working or waiting. */
export const CONVERSATION_IMPORT_KEEPALIVE_MS = 60_000;

/** Registers a real run so a cancel request can find it; release it when the run ends. */
export function trackConversationImportRun(requestId: string): {
  shouldStop: () => boolean;
  release: () => void;
} {
  const flag = { stop: false };
  stopFlags.set(requestId, flag);
  return {
    shouldStop: () => flag.stop,
    release: () => {
      if (stopFlags.get(requestId) === flag) stopFlags.delete(requestId);
    },
  };
}

/** Asks a running or queued batch to stop before its next conversation. False if none has that id. */
export function stopConversationImportRun(requestId: string): boolean {
  const flag = stopFlags.get(requestId);
  if (!flag) return false;
  flag.stop = true;
  return true;
}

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
    .filter(([, count]) => count >= CONVERSATION_IMPORT_LIMIT_HINT)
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
    [...newest.values()].map(async (session): Promise<FoundConversation> => {
      const placement = memo(placements, session.cwd, () =>
        deps.workspaceProvisioning.describeImportPlacement(session.cwd),
      );
      const thread = existing.get(session.providerHandleId);
      let status: ConversationImportStatus;
      if (thread) status = thread.archived ? "archived_in_vorteo" : "in_vorteo";
      else if (!(await memo(directories, session.cwd, () => deps.isDirectory(session.cwd))))
        status = "folder_missing";
      else if (now - session.lastActivityAt.getTime() < CONVERSATION_IN_USE_WINDOW_MS)
        status = "in_use";
      else status = "available";
      const found: FoundConversation = {
        session,
        programId: programOf(deps, session.provider),
        status,
        placement: await placement,
      };
      if (thread && !thread.hidden) found.agentId = thread.agentId;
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
  request: ConversationImportRequest,
  hooks: ConversationImportRunHooks = {},
): Promise<ConversationImportRunResult> {
  if (request.conversations.length > CONVERSATION_IMPORT_BATCH_LIMIT) {
    throw new Error(
      `Choose at most ${CONVERSATION_IMPORT_BATCH_LIMIT} conversations to bring in at a time.`,
    );
  }
  if (request.dryRun) return planAndRun(deps, request, hooks);
  return runOneImportBatch(deps.agentManager, () => planAndRun(deps, request, hooks));
}

/**
 * Runs a real import batch after any other one on this daemon, so two runs, of either kind of
 * import, cannot both decide a conversation is new.
 */
export async function runOneImportBatch<T>(
  agentManager: object,
  run: () => Promise<T>,
): Promise<T> {
  const previous = runningBatches.get(agentManager) ?? Promise.resolve();
  const current = previous.catch(() => undefined).then(run);
  runningBatches.set(agentManager, current);
  try {
    return await current;
  } finally {
    if (runningBatches.get(agentManager) === current) runningBatches.delete(agentManager);
  }
}

async function planAndRun(
  deps: ConversationImportDeps,
  request: ConversationImportRequest,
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

  const items: AgentImportConversationResultPayload[] = [];
  const planned: PlannedImport[] = [];
  const seen = new Set<string>();
  for (const selection of request.conversations) {
    const key = conversationKey(programOf(deps, selection.providerId), selection.providerHandleId);
    if (seen.has(key)) continue;
    seen.add(key);
    const conversation = byKey.get(key);
    if (!conversation) {
      items.push(notFoundResult(deps, selection));
      continue;
    }
    const base = baseResult(conversation);
    if (conversation.status !== "available") {
      items.push({ ...base, outcome: "skipped", reason: conversation.status });
    } else if (conversation.placement.kind === "new_project" && !createProjects) {
      items.push({ ...base, outcome: "skipped", reason: "new_project_skipped" });
    } else {
      planned.push({ index: items.length, conversation });
      items.push({ ...base, outcome: "will_import" });
    }
  }

  if (!dryRun) {
    // Threads that hold a conversation, updated as the batch goes; a single import
    // racing the batch is caught by the import's own check under its lock.
    const held = await collectExistingThreads(deps);
    let completed = 0;
    for (const { index, conversation } of planned) {
      // A stop waits for the conversation in progress, so nothing is left half imported.
      items[index] = hooks.shouldStop?.()
        ? { ...baseResult(conversation), outcome: "skipped", reason: "cancelled" }
        : await importOneSafely(deps, conversation, held, createProjects, hooks);
      completed += 1;
      hooks.onItem?.(items[index]!, completed, planned.length);
    }
  }

  const added = planned
    .map(({ index, conversation }) => ({ item: items[index]!, conversation }))
    .filter(({ item }) =>
      dryRun
        ? item.outcome === "will_import"
        : item.outcome !== "skipped" && item.agentId !== undefined,
    );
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

/** Any failure for one conversation becomes its own result; the batch carries on. */
async function importOneSafely(
  deps: ConversationImportDeps,
  conversation: FoundConversation,
  held: Map<string, ExistingThread>,
  createProjects: boolean,
  hooks: ConversationImportRunHooks,
): Promise<AgentImportConversationResultPayload> {
  try {
    return await importOne(deps, conversation, held, createProjects, hooks);
  } catch (error) {
    deps.logger.warn(
      { err: error, providerHandleId: conversation.session.providerHandleId },
      "Conversation import failed",
    );
    return {
      ...baseResult(conversation),
      outcome: "failed",
      reason: "import_failed",
      message: error instanceof Error ? error.message : String(error),
    };
  }
}

async function importOne(
  deps: ConversationImportDeps,
  conversation: FoundConversation,
  held: Map<string, ExistingThread>,
  createProjects: boolean,
  hooks: ConversationImportRunHooks,
): Promise<AgentImportConversationResultPayload> {
  const base = baseResult(conversation);
  const { session } = conversation;
  const thread = held.get(session.providerHandleId);
  if (thread) {
    return {
      ...base,
      outcome: "skipped",
      reason: thread.archived ? "archived_in_vorteo" : "in_vorteo",
      ...(thread.hidden ? {} : { agentId: thread.agentId }),
    };
  }
  // A project archived during a long run would otherwise be made anew.
  const placement = await deps.workspaceProvisioning.describeImportPlacement(session.cwd);
  if (placement.kind === "new_project" && !createProjects) {
    return { ...base, outcome: "skipped", reason: "new_project_skipped" };
  }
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
  const agentId = imported.snapshot.id;
  held.set(session.providerHandleId, { agentId, archived: false, hidden: false });
  if (imported.createdWorkspace) await hooks.onWorkspaceCreated?.(imported.createdWorkspace);

  const verification = await verifyImportedThread(deps, conversation, placement, agentId);
  // The thread stays; only its runtime is unloaded, as after a restart, so a large
  // batch does not leave one provider process running per conversation.
  await deps.agentManager.closeAgent(agentId).catch((error: unknown) => {
    deps.logger.warn({ err: error, agentId }, "Could not unload an imported thread");
  });
  return {
    ...base,
    placement: verification.placement ?? base.placement,
    agentId,
    timelineItems: imported.timelineSize,
    verified: verification.failed.length === 0,
    ...(verification.failed.length > 0
      ? { outcome: "failed", reason: "not_verified", failedChecks: verification.failed }
      : { outcome: "imported" }),
  };
}

interface Verification {
  failed: string[];
  /** Where the thread really is, read back from the registries. */
  placement: AgentImportPlacementPayload | null;
}

/** Re-reads what the import created and returns the checks that did not pass. */
async function verifyImportedThread(
  deps: ConversationImportDeps,
  conversation: FoundConversation,
  placement: ImportPlacement,
  agentId: string,
): Promise<Verification> {
  const { session } = conversation;
  const failed: string[] = [];
  const record = await deps.agentStorage.get(agentId);
  if (!record || record.archivedAt) failed.push("thread_saved");
  if (
    !record ||
    record.provider !== session.provider ||
    !holdsProviderSession(record.persistence, session.providerHandleId)
  ) {
    failed.push("same_conversation");
  }
  if (!record || !createRealpathAwarePathMatcher(session.cwd)(record.cwd)) {
    failed.push("same_folder");
  }
  const workspace = record?.workspaceId
    ? await deps.workspaceRegistry.get(record.workspaceId)
    : null;
  const project = workspace ? await deps.projectRegistry.get(workspace.projectId) : null;
  if (!workspace || workspace.archivedAt || !project || project.archivedAt) {
    failed.push("planned_project");
  } else if (!isPlannedProject(placement, project)) {
    failed.push("planned_project");
  }
  const live = deps.agentManager.getAgent(agentId);
  if (!live || deps.agentManager.getTimeline(agentId).length === 0) failed.push("history_loaded");
  return {
    failed,
    placement: project
      ? {
          projectId: project.projectId,
          projectName: project.displayName,
          placement: placement.kind,
        }
      : null,
  };
}

export function isPlannedProject(
  placement: ImportPlacement,
  project: PersistedProjectRecord,
): boolean {
  if (placement.kind === "new_project") {
    return areEquivalentPaths(logicalProjectsPath(project.rootPath), placement.rootPath);
  }
  return project.projectId === placementProjectId(placement);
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

function notFoundResult(
  deps: ConversationImportDeps,
  selection: ConversationSelection,
): AgentImportConversationResultPayload {
  return {
    providerId: selection.providerId,
    providerHandleId: selection.providerHandleId,
    programId: programOf(deps, selection.providerId),
    title: null,
    outcome: "skipped",
    reason: "not_found",
  };
}

/** Projects that gain threads: in a dry run as planned, after a run as created. */
function summarizeProjects(
  added: AddedThread[],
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

/**
 * Threads per project as the sidebar shows them: top-level, unarchived, outside
 * background workspaces, in projects that are not archived.
 */
async function countThreadsByProject(deps: ConversationImportDeps): Promise<Map<string, number>> {
  const activeProjects = new Set(
    (await deps.projectRegistry.list())
      .filter((project) => !project.archivedAt)
      .map((project) => project.projectId),
  );
  const workspaces = new Map(
    (await deps.workspaceRegistry.list())
      .filter(
        (workspace) =>
          !workspace.archivedAt && !workspace.background && activeProjects.has(workspace.projectId),
      )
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
 * Threads that hold a provider session, by session id, active ones first. The id
 * alone decides: a conversation carried between accounts keeps its id in each
 * folder, and a deleted account's archived threads keep theirs.
 */
export async function collectExistingThreads(
  deps: Pick<ConversationImportDeps, "agentManager" | "agentStorage">,
): Promise<Map<string, ExistingThread>> {
  const threads = new Map<string, ExistingThread>();
  const add = (
    persistence: { sessionId: string; nativeHandle?: string } | null | undefined,
    thread: ExistingThread,
  ) => {
    if (!persistence) return;
    for (const id of [persistence.sessionId, persistence.nativeHandle]) {
      if (!id) continue;
      const current = threads.get(id);
      if (current && !current.archived) {
        if (thread.hidden) current.hidden = true;
        continue;
      }
      threads.set(id, { ...thread, hidden: Boolean(thread.hidden || current?.hidden) });
    }
  };
  const records = await deps.agentStorage.list();
  const storedById = new Map(records.map((record) => [record.id, record]));
  for (const agent of deps.agentManager.listAgents({ includeInternal: true })) {
    const stored = storedById.get(agent.id);
    if (stored?.archivedAt) continue;
    add(agent.persistence, {
      agentId: agent.id,
      archived: false,
      hidden: Boolean(
        agent.internal ||
        stored?.internal ||
        stored?.factoryPrivateAcceptance ||
        isPrivateAcceptanceWorkspace(agent.cwd) ||
        (stored && isPrivateAcceptanceWorkspace(stored.cwd)),
      ),
    });
  }
  for (const record of records) {
    add(record.persistence, {
      agentId: record.id,
      archived: Boolean(record.archivedAt),
      hidden: Boolean(
        record.internal ||
        record.factoryPrivateAcceptance ||
        isPrivateAcceptanceWorkspace(record.cwd),
      ),
    });
  }
  return threads;
}

export function toPlacementPayload(placement: ImportPlacement): AgentImportPlacementPayload {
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
