import { isPrivateAcceptanceWorkspace } from "../private-acceptance-workspace.js";
import type { PersistedWorkspaceRecord, WorkspaceRegistry } from "../../workspace-registry.js";
import { activeFactoryMembership } from "../../workspace-lifecycle/policy.js";
import { withWorkspaceLocks, type WorkspaceLifecycleLock } from "../../workspace-lifecycle/lock.js";
import type { AgentManager, AgentMove, AgentMoveResult } from "../agent-manager.js";
import type { AgentStorage } from "../agent-storage.js";
import type { PreviewsService } from "../../previews/service.js";
import type { PreviewsMoved } from "../../previews/store.js";
import { AgentMoveRefusal } from "./refusal.js";

export interface AgentMoveDependencies {
  agentManager: Pick<AgentManager, "getAgent" | "withAgentMove">;
  agentStorage: Pick<AgentStorage, "get">;
  workspaceRegistry: Pick<WorkspaceRegistry, "get">;
  workspaceLock?: WorkspaceLifecycleLock;
  /** Re-homes the artifacts a thread published. Absent on a daemon that keeps no artifacts. */
  artifacts: Pick<PreviewsService, "moveThread"> | null;
  now?: () => Date;
}

/** The artifact step runs after the move and can fail on its own; the move still stands. */
export type ArtifactsOutcome = PreviewsMoved | { failed: string };

export interface AgentMoveOutcome extends AgentMoveResult {
  artifacts: ArtifactsOutcome;
}

/** The owner, or a thread acting through its tools. */
export type AgentMoveRequester = { kind: "owner" } | { kind: "agent"; agentId: string };

export interface AgentMoveRequest {
  agentId: string;
  workspaceId: string;
  requester: AgentMoveRequester;
}

/**
 * Moves a thread to another workspace on this daemon. It stays the same thread: its id,
 * conversation, checklist, questions, journal and supervisor links are untouched, and only
 * where it lives changes. The artifacts it published are filed by workspace, so they are
 * re-homed with it. Files stay in the folder they are in.
 */
export async function moveAgentCommand(
  dependencies: AgentMoveDependencies,
  request: AgentMoveRequest,
): Promise<AgentMoveOutcome> {
  const { agentManager, workspaceRegistry, workspaceLock } = dependencies;
  const initial = await requirePublicThread(dependencies, request.agentId);
  const originId = initial.workspaceId;
  const workspaceIds = [request.workspaceId];
  if (originId) workspaceIds.push(originId);

  async function performMove(
    moveAgent: (move: AgentMove) => Promise<AgentMoveResult>,
  ): Promise<AgentMoveOutcome> {
    const source = await requirePublicThread(dependencies, request.agentId);
    if (source.workspaceId !== originId)
      throw new AgentMoveRefusal(
        "changed",
        "This thread was moved by another request. Nothing was changed.",
      );

    const destination = await workspaceRegistry.get(request.workspaceId);
    if (!destination || destination.archivedAt)
      throw new AgentMoveRefusal(
        "destination-unavailable",
        "That workspace is archived or no longer exists. Choose another one.",
      );
    assertThreadsMayMove(destination, "That workspace");
    const origin = originId ? await workspaceRegistry.get(originId) : null;
    if (origin?.archivedAt)
      throw new AgentMoveRefusal("archived", "Restore this thread's workspace before moving it.");
    if (origin) assertThreadsMayMove(origin, "This thread's workspace");
    assertUnprotected([origin, destination]);
    if (request.requester.kind === "agent")
      await assertWithinRequesterProject(dependencies, request.requester.agentId, [
        origin,
        destination,
      ]);

    if (source.workspaceId === request.workspaceId) {
      const record = await dependencies.agentStorage.get(request.agentId);
      if (record?.archivedAt)
        throw new AgentMoveRefusal("archived", "Restore this thread before moving it.");
      return repeatArtifactStep(dependencies, source, request.workspaceId);
    }

    const moved = await moveAgent({
      from: source.workspaceId,
      to: { workspaceId: destination.workspaceId, cwd: destination.cwd },
      at: (dependencies.now?.() ?? new Date()).toISOString(),
      by: request.requester.kind === "agent" ? request.requester.agentId : null,
    });
    return {
      ...moved,
      artifacts: await moveArtifacts(dependencies, request.agentId, destination.workspaceId),
    };
  }

  function moveWithAgentLock(): Promise<AgentMoveOutcome> {
    return agentManager.withAgentMove(request.agentId, performMove);
  }

  // Archive takes workspace locks before it takes a thread lock.
  return workspaceLock
    ? withWorkspaceLocks(workspaceLock, workspaceIds, moveWithAgentLock)
    : moveWithAgentLock();
}

async function moveArtifacts(
  dependencies: AgentMoveDependencies,
  agentId: string,
  workspaceId: string,
): Promise<ArtifactsOutcome> {
  if (!dependencies.artifacts) return { moved: 0, stayed: 0 };
  try {
    return await dependencies.artifacts.moveThread(agentId, workspaceId);
  } catch (error) {
    // The thread has already moved, so the failure is reported with the move, not instead of it.
    return { failed: error instanceof Error ? error.message : String(error) };
  }
}

/**
 * A thread already in the destination may have left artifacts behind: an earlier move's
 * artifact step failed. Asking again repeats that step, which changes nothing when there is
 * nothing left to bring.
 */
async function repeatArtifactStep(
  dependencies: AgentMoveDependencies,
  thread: { id: string; cwd: string },
  workspaceId: string,
): Promise<AgentMoveOutcome> {
  const artifacts = await moveArtifacts(dependencies, thread.id, workspaceId);
  const nothingToBring = !("failed" in artifacts) && artifacts.moved === 0;
  if (nothingToBring)
    throw new AgentMoveRefusal("same-workspace", "This thread already lives in that workspace.");
  const placement = { workspaceId, cwd: thread.cwd };
  return { agentId: thread.id, from: placement, to: placement, artifacts };
}

async function findThread(dependencies: AgentMoveDependencies, agentId: string) {
  return (
    dependencies.agentManager.getAgent(agentId) ?? (await dependencies.agentStorage.get(agentId))
  );
}

async function requirePublicThread(dependencies: AgentMoveDependencies, agentId: string) {
  const thread = await findThread(dependencies, agentId);
  if (!thread || thread.internal)
    throw new AgentMoveRefusal("not-found", "This thread no longer exists.");
  return thread;
}

/** Vorteo System, Factory and private Acceptance bind their threads to their workspaces. */
function assertThreadsMayMove(
  workspace: Pick<PersistedWorkspaceRecord, "cwd" | "systemMembership" | "factoryMembership">,
  subject: string,
): void {
  if (workspace.systemMembership)
    throw new AgentMoveRefusal(
      "managed",
      `${subject} is managed by Vorteo System, so threads cannot move in or out of it.`,
    );
  if (activeFactoryMembership(workspace) || isPrivateAcceptanceWorkspace(workspace.cwd))
    throw new AgentMoveRefusal(
      "managed",
      `${subject} is managed by Factory, so threads cannot move in or out of it.`,
    );
}

/**
 * Protection keeps a workspace's threads from being archived. A thread moved out could then be
 * archived, and one moved in would be shielded, so protection is lifted first, which only the
 * owner can do. Every requester is refused: a request cannot prove it comes from the owner.
 */
function assertUnprotected(
  workspaces: Array<Pick<PersistedWorkspaceRecord, "protected"> | null>,
): void {
  if (workspaces.some((workspace) => workspace?.protected))
    throw new AgentMoveRefusal(
      "protected",
      "One of these workspaces is protected. Turn off its protection before moving this thread.",
    );
}

type ProjectPlacement = Pick<PersistedWorkspaceRecord, "projectId" | "projectMembership">;

/**
 * A thread may rearrange threads only inside the project it lives in. The owner moves threads
 * across projects from the interface.
 */
async function assertWithinRequesterProject(
  dependencies: AgentMoveDependencies,
  requesterId: string,
  workspaces: Array<ProjectPlacement | null>,
): Promise<void> {
  const requester = await findThread(dependencies, requesterId);
  const home = requester?.workspaceId
    ? await dependencies.workspaceRegistry.get(requester.workspaceId)
    : null;
  const withinProject =
    home !== null && workspaces.every((workspace) => workspace && isSameProject(workspace, home));
  if (!withinProject)
    throw new AgentMoveRefusal(
      "other-project",
      "A thread can move threads only between workspaces of its own project. Ask the owner to move this one.",
    );
}

/** The project a workspace shows under: its own, or the one it was placed in. */
function isSameProject(left: ProjectPlacement, right: ProjectPlacement): boolean {
  return (
    left.projectId === right.projectId &&
    (left.projectMembership?.key ?? null) === (right.projectMembership?.key ?? null)
  );
}
