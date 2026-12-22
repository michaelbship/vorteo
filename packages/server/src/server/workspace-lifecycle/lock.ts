export const WORKSPACE_ARCHIVED_ERROR_CODE = "agent_workspace_archived";

export class WorkspaceArchivedError extends Error {
  readonly code = WORKSPACE_ARCHIVED_ERROR_CODE;
  readonly workspaceId: string;
  readonly agentId: string | undefined;

  constructor(workspaceId: string, agentId?: string) {
    super(
      agentId
        ? `Cannot unarchive thread ${agentId} because its workspace ${workspaceId} is archived. Restore the workspace first.`
        : `Workspace ${workspaceId} is archived. Restore the workspace first or choose an active workspace.`,
    );
    this.name = "WorkspaceArchivedError";
    this.workspaceId = workspaceId;
    this.agentId = agentId;
  }
}

export function isWorkspaceArchivedError(error: unknown): error is WorkspaceArchivedError {
  return error instanceof WorkspaceArchivedError;
}

export const AGENT_ARCHIVED_ERROR_CODE = "agent_archived";

export class AgentArchivedError extends Error {
  readonly code = AGENT_ARCHIVED_ERROR_CODE;
  readonly agentId: string;

  constructor(agentId: string) {
    super(
      `Cannot send a prompt to archived thread ${agentId}. Unarchive the thread first or target an active thread.`,
    );
    this.name = "AgentArchivedError";
    this.agentId = agentId;
  }
}

export function isAgentArchivedError(error: unknown): error is AgentArchivedError {
  return error instanceof AgentArchivedError;
}

export class WorkspaceArchiveFailedError extends Error {
  readonly code = "workspace_archive_failed";
  readonly workspaceId: string;
  readonly failedAgentIds: readonly string[];

  constructor(
    workspaceId: string,
    message: string,
    failedAgentIds: readonly string[] = [],
    cause?: unknown,
  ) {
    super(message, cause !== undefined ? { cause } : undefined);
    this.name = "WorkspaceArchiveFailedError";
    this.workspaceId = workspaceId;
    this.failedAgentIds = failedAgentIds;
  }
}

export interface WorkspaceLifecycleLock {
  withLock<T>(workspaceId: string, fn: () => Promise<T>): Promise<T>;
}

/**
 * Serializes lifecycle transitions (archive, restore, agent creation, unarchive) for a single
 * workspaceId. Lock hierarchy: always acquire workspace lock before per-agent lifecycle lock.
 * The lock is not re-entrant: a holder that asks for the same workspace again waits forever.
 */
export function createWorkspaceLifecycleLock(): WorkspaceLifecycleLock {
  const tails = new Map<string, Promise<void>>();

  async function withLock<T>(workspaceId: string, fn: () => Promise<T>): Promise<T> {
    const previous = tails.get(workspaceId) ?? Promise.resolve();
    let release!: () => void;
    const current = new Promise<void>((resolve) => {
      release = resolve;
    });
    const tail = previous.then(() => current);
    tails.set(workspaceId, tail);

    await previous;
    try {
      return await fn();
    } finally {
      release();
      if (tails.get(workspaceId) === tail) {
        tails.delete(workspaceId);
      }
    }
  }

  return { withLock };
}

/**
 * Holds several workspaces' locks at once, each taken once and in id order, so two callers that
 * lock overlapping workspaces never wait on each other in a cycle.
 */
export function withWorkspaceLocks<T>(
  lock: WorkspaceLifecycleLock,
  workspaceIds: Iterable<string>,
  fn: () => Promise<T>,
): Promise<T> {
  const ids = [...new Set(workspaceIds)].toSorted();
  const lockFrom = (index: number): Promise<T> => {
    const workspaceId = ids[index];
    if (workspaceId === undefined) return fn();
    return lock.withLock(workspaceId, () => lockFrom(index + 1));
  };
  return lockFrom(0);
}
