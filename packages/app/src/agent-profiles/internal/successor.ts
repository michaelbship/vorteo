import type { QueryClient } from "@tanstack/react-query";
import type { InstallationProfilesSnapshot } from "@getpaseo/protocol/execution-installation";
import {
  readDestinationWorkspaces,
  type DestinationWorkspaceClient,
} from "./destination-workspaces";
import type { DaemonClient } from "@getpaseo/client/internal/daemon-client";
import type { AgentProfile, AgentSnapshotPayload } from "@getpaseo/protocol/messages";
import { PARENT_AGENT_ID_LABEL } from "@getpaseo/protocol/agent-labels";
import { assertProfileNodeAccessSupported } from "./capabilities";
import { assertDestinationProfileLaunchSupported } from "./draft-node-access-guard";

type HandoffClient = Pick<
  DaemonClient,
  "fetchAgentTimeline" | "fetchAgent" | "fetchAgents" | "createAgent"
> &
  Partial<Pick<DaemonClient, "supportsAgentProfileNodeAccess" | "getDaemonConfig">>;

export async function readProfileHandoff(client: HandoffClient, source: AgentSnapshotPayload) {
  if (source.activeTurn || source.status === "running") {
    throw new Error("Stop the current thread before handing it to another preset.");
  }
  const timeline = await client.fetchAgentTimeline(source.id, { direction: "tail", limit: 100 });
  const messages = timeline.entries
    .flatMap((entry) => {
      const item = entry.item;
      if (item.type !== "user_message" && item.type !== "assistant_message") return [];
      return [`${item.type}:\n${item.text}`];
    })
    .slice(-30);
  return messages.join("\n\n").slice(-50_000);
}

/** Uses recorded text, never asks the exhausted provider to summarize itself. */
export async function createProfileSuccessor(
  client: HandoffClient,
  source: AgentSnapshotPayload,
  profile: AgentProfile,
  reviewedContext: string,
  options?: {
    serverId?: string;
    queryClient?: QueryClient;
    readInstallationProfiles?: () => Promise<InstallationProfilesSnapshot>;
  },
) {
  assertProfileNodeAccessSupported(profile, client.supportsAgentProfileNodeAccess?.() === true);
  await validateTaskHandoff(client, source, reviewedContext);
  // Refresh destination policy immediately before dispatch so edits made while reviewing
  // handoff context cannot bypass node-access enforcement on an older daemon.
  await assertDestinationProfileLaunchSupported({
    serverId: options?.serverId ?? "",
    profileId: profile.id,
    knownProfile: profile,
    queryClient: options?.queryClient,
    client,
    readInstallationProfiles: options?.readInstallationProfiles,
  });
  // A successor never gets more nodes than its source, including legacy threads where
  // source.attachedNodeIds was undefined.
  const sourceAttachedNodeIds = [...(source.attachedNodeIds ?? [])];
  const sourcePrimaryNodeId =
    source.primaryNodeId && sourceAttachedNodeIds.includes(source.primaryNodeId)
      ? source.primaryNodeId
      : undefined;
  return client.createAgent({
    config: {
      provider: profile.provider,
      profileId: profile.id,
      model: profile.model,
      thinkingOptionId: profile.thinkingOptionId,
      cwd: source.cwd,
      title: source.title ?? "Continued thread",
    },
    workspaceId: source.workspaceId,
    labels: { "paseo:continued-from": source.id },
    attachedNodeIds: sourceAttachedNodeIds,
    ...(sourcePrimaryNodeId ? { primaryNodeId: sourcePrimaryNodeId } : {}),
    ...(source.hostExcluded ? { hostExcluded: true } : {}),
    initialPrompt:
      `Continue thread ${source.id} using the selected preset. Review the working tree before changing anything. ` +
      `The following is user-reviewed handoff context, initially drawn from at most 30 recent text messages. ` +
      `Attachments, tool results and hidden provider state are not transferred automatically. Ask for missing context when necessary.\n\n<recorded-context>\n${reviewedContext}\n</recorded-context>`,
  });
}

export async function validateTaskHandoff(
  client: HandoffClient,
  source: AgentSnapshotPayload,
  reviewedContext: string,
) {
  if (source.activeTurn || source.status === "running") {
    throw new Error("Stop the current thread before handing it to another preset.");
  }
  const children = await client.fetchAgents({
    filter: {
      labels: { [PARENT_AGENT_ID_LABEL]: source.id },
      statuses: ["running", "initializing"],
    },
    page: { limit: 1 },
  });
  if (children.entries.length)
    throw new Error("Stop this thread's active workers before creating a successor.");
  if (!reviewedContext.trim() || reviewedContext.length > 50_000) {
    throw new Error("Provide handoff context between 1 and 50,000 characters.");
  }
  const current = await client.fetchAgent(source.id);
  if (!current || current.agent.activeTurn || current.agent.updatedAt !== source.updatedAt) {
    throw new Error("The source thread changed. Review it and retry the handoff.");
  }
}

export async function createEnvironmentProfileSuccessor(input: {
  sourceClient: HandoffClient;
  destinationClient: Pick<DaemonClient, "createAgent"> &
    Partial<Pick<DaemonClient, "supportsAgentProfileNodeAccess" | "getDaemonConfig">> &
    DestinationWorkspaceClient;
  source: AgentSnapshotPayload;
  sourceServerId: string;
  destinationServerId?: string;
  queryClient?: QueryClient;
  readInstallationProfiles?: () => Promise<InstallationProfilesSnapshot>;
  profile: AgentProfile;
  reviewedContext: string;
  workspaceId: string;
  idempotencyKey?: string;
}) {
  assertProfileNodeAccessSupported(
    input.profile,
    input.destinationClient.supportsAgentProfileNodeAccess?.() === true,
  );
  await validateTaskHandoff(input.sourceClient, input.source, input.reviewedContext);
  const destination = await readDestinationWorkspaces(input.destinationClient);
  const workspace = destination.find((item) => item.id === input.workspaceId && !item.archivingAt);
  if (!workspace)
    throw new Error("The destination workspace is no longer available. Select another workspace.");
  await assertDestinationProfileLaunchSupported({
    serverId: input.destinationServerId ?? "",
    profileId: input.profile.id,
    knownProfile: input.profile,
    queryClient: input.queryClient,
    client: input.destinationClient,
    readInstallationProfiles: input.readInstallationProfiles,
  });
  const cwd = workspace.workspaceDirectory ?? workspace.projectRootPath;
  // Cross-environment successors never widen beyond the source thread's node scope and
  // never inherit destination draft defaults.
  return input.destinationClient.createAgent({
    idempotencyKey: input.idempotencyKey,
    config: {
      provider: input.profile.provider,
      profileId: input.profile.id,
      model: input.profile.model,
      thinkingOptionId: input.profile.thinkingOptionId,
      cwd,
      title: input.source.title ?? "Continued thread",
    },
    workspaceId: workspace.id,
    labels: {
      "paseo:continued-from": input.source.id,
      "paseo:continued-from-server": input.sourceServerId,
    },
    attachedNodeIds: [],
    initialPrompt: `Continue thread ${input.source.id} from another execution environment using the selected preset. Review the destination working tree before changing anything. Files, attachments, tool results and provider state were not transferred. The previous working directory was ${input.source.cwd}. Verify paths and ask for missing context when necessary.\n\n<recorded-context>\n${input.reviewedContext}\n</recorded-context>`,
  });
}
