import type { AgentSessionConfig } from "@getpaseo/protocol/agent-types";
import type { AgentSnapshotPayload, CreateAgentRequestMessage } from "@getpaseo/protocol/messages";
import type { DaemonClient } from "@getpaseo/client/internal/daemon-client";
import { encodeImages } from "@/utils/encode-images";
import type { UserMessageImageAttachment } from "@/types/stream";
import {
  clearAttachedNodes,
  resolveDraftNodeCreationPayload,
} from "@/task-environments/attached-nodes-store";

export interface WorkspaceDraftAgentRequest {
  workspaceId: string;
  config: AgentSessionConfig;
  text: string;
  clientMessageId: string;
  images?: UserMessageImageAttachment[];
  attachments?: CreateAgentRequestMessage["attachments"];
  attachedNodeIds?: string[];
  primaryNodeId?: string | null;
  hostExcluded?: boolean;
}

/**
 * Shared by the workspace draft tab and by the new-workspace screen when it finishes creation
 * after the user has already navigated away and no draft tab will ever mount.
 */
export async function requestWorkspaceDraftAgent(
  client: DaemonClient,
  request: WorkspaceDraftAgentRequest,
): Promise<AgentSnapshotPayload> {
  const images = await encodeImages(request.images);
  const serverId = client.getLastServerInfoMessage()?.serverId ?? null;
  const fallbackNodes = resolveDraftNodeCreationPayload(serverId, {
    supportsExecutionNodes: client.supportsExecutionNodes(),
    supportsLiveAttach: client.supportsExecutionNodesLiveAttach(),
  });
  const attachedNodeIds = request.attachedNodeIds ?? fallbackNodes.attachedNodeIds;
  const primaryNodeId = request.primaryNodeId ?? fallbackNodes.primaryNodeId;
  const hostExcluded = request.hostExcluded ?? fallbackNodes.hostExcluded;
  const created = await client.createAgent({
    config: request.config,
    workspaceId: request.workspaceId,
    clientMessageId: request.clientMessageId,
    ...(request.text ? { initialPrompt: request.text } : {}),
    ...(images && images.length > 0 ? { images } : {}),
    ...(request.attachments && request.attachments.length > 0
      ? { attachments: request.attachments }
      : {}),
    ...(attachedNodeIds !== undefined ? { attachedNodeIds } : {}),
    ...(primaryNodeId ? { primaryNodeId } : {}),
    ...(hostExcluded ? { hostExcluded: true } : {}),
  });
  if (serverId) {
    clearAttachedNodes(serverId);
  }
  return created;
}
