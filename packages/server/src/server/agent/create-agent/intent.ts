import { PARENT_AGENT_ID_LABEL, THREAD_FOLDER_ID_LABEL } from "@getpaseo/protocol/agent-labels";
import { folderLabelForNewThread } from "../thread-folder-filing.js";

export interface CreateAgentCaller {
  id: string;
  cwd: string;
  workspaceId?: string;
  /** The caller's own labels. A new thread takes the caller's folder from them. */
  labels?: Record<string, string>;
}

export interface CreateAgentPlacement {
  workspaceId: string;
  cwd: string;
}

export interface CreateWorkspaceOptions {
  reuseDirectoryRecord: boolean;
}

export interface CreateAgentIntent {
  workspaceId: string;
  cwd: string;
  parentAgentId: string | null;
  labels: Record<string, string>;
}

export async function resolveCreateAgentIntent(input: {
  explicitWorkspaceId?: string;
  caller: CreateAgentCaller | null;
  labels?: Record<string, string>;
  /** The sidebar folder an agent named for the new thread; an empty string is the top level. */
  folderId?: string;
  /**
   * When a workspace must be made, use the live one at the same directory instead. It is read
   * only then: a named workspace or the caller's own decides the record without it.
   */
  reuseDirectoryRecord?: boolean;
  childAgentDefaultLabels?: Record<string, string>;
  resolveWorkspace: (workspaceId: string) => Promise<CreateAgentPlacement>;
  createWorkspace: (options: CreateWorkspaceOptions) => Promise<CreateAgentPlacement>;
  legacyDetached?: boolean;
}): Promise<CreateAgentIntent> {
  const parentAgentId = input.legacyDetached ? null : (input.caller?.id ?? null);
  const placement = await resolvePlacement(input);
  const labels: Record<string, string> = {
    ...input.childAgentDefaultLabels,
    ...input.labels,
    ...(parentAgentId ? { [PARENT_AGENT_ID_LABEL]: parentAgentId } : {}),
  };

  // COMPAT(detachedCreate): legacy callers may still request detached creation.
  // Added in v0.2.0; remove after 2027-01-17 once detached creation is outside the floor.
  // The delete also strips a parent label injected through input.labels.
  if (input.legacyDetached) {
    delete labels[PARENT_AGENT_ID_LABEL];
  }

  // Filing is not parentage: a detached thread still starts in its starter's folder.
  const folderId = folderLabelForNewThread({
    folderId: input.folderId,
    labels: input.labels,
    callerLabels: input.caller?.labels,
  });
  if (folderId !== undefined) labels[THREAD_FOLDER_ID_LABEL] = folderId;

  return { ...placement, parentAgentId, labels };
}

async function resolvePlacement(input: {
  explicitWorkspaceId?: string;
  caller: CreateAgentCaller | null;
  reuseDirectoryRecord?: boolean;
  resolveWorkspace: (workspaceId: string) => Promise<CreateAgentPlacement>;
  createWorkspace: (options: CreateWorkspaceOptions) => Promise<CreateAgentPlacement>;
}): Promise<CreateAgentPlacement> {
  if (input.explicitWorkspaceId) {
    return input.resolveWorkspace(input.explicitWorkspaceId);
  }
  if (input.caller) {
    if (!input.caller.workspaceId) {
      throw new Error(`Caller agent ${input.caller.id} has no workspace`);
    }
    return { workspaceId: input.caller.workspaceId, cwd: input.caller.cwd };
  }
  return input.createWorkspace({ reuseDirectoryRecord: input.reuseDirectoryRecord === true });
}
