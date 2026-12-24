import { getParentAgentIdFromLabels } from "@getpaseo/protocol/agent-labels";
import type { AgentProfile } from "@getpaseo/protocol/agent-profile";
import { useEffect, useMemo } from "react";
import { useAgentProfiles } from "@/agent-profiles";
import { findThreadChromeFeature } from "@/composer/agent-controls/thread-chrome-switch";
import { getHostRuntimeStore, useHostRuntimeClient } from "@/runtime/host-runtime";
import { useSessionStore, type Agent } from "@/stores/session-store";
import { useExecutionNodesSnapshot } from "@/task-environments/attached-nodes-picker";
import {
  BROWSER_FEATURE_ID,
  reviewThreads,
  type CapabilityThread,
  type FixPlan,
  type ThreadReview,
} from "./model";

const MODIFIED_SUFFIX = " (modified)";
export const NO_PROJECT = "No project";

/** What this Host lets the review change, and why not where it does not. */
export interface HostAbilities {
  /** False on a Host that predates live Node changes: the review is read-only there. */
  supportsNodeChanges: boolean;
  /** This browser session may change a thread's Nodes: a direct, password owner session. */
  mayChangeNodes: boolean;
  refusal: "password_not_configured" | "session_not_eligible" | null;
  supportsSharing: boolean;
  sharesByDefault: boolean;
  /** The Host keeps a thread on its profile when browser access changes from the review. */
  keepsProfileOnBrowserChange: boolean;
}

export interface HostReview {
  serverId: string;
  /** False until the Host's profiles and Nodes have arrived. */
  ready: boolean;
  abilities: HostAbilities;
  reviews: ThreadReview[];
  /** Thread id to the folder it is listed under. */
  folders: Record<string, string>;
  nodeLabels: Record<string, string>;
}

function rawFeature(features: unknown, key: string): boolean {
  // Read by name: a capability newer than this interface's schema is still honoured once known.
  return (features as Record<string, unknown> | undefined)?.[key] === true;
}

function reportedProfile(agent: Agent) {
  const reportedName = agent.profile?.name ?? null;
  const modified = reportedName?.endsWith(MODIFIED_SUFFIX) === true;
  return {
    profileId: agent.profile?.id ?? null,
    profileName:
      modified && reportedName ? reportedName.slice(0, -MODIFIED_SUFFIX.length) : reportedName,
    modifiedSinceLaunch: modified,
  };
}

function nodeBinding(agent: Agent) {
  const labelParent = getParentAgentIdFromLabels(agent.labels);
  const creator = agent.createdByAgentId ?? null;
  const independent = agent.nodePolicy?.independent === true;
  return {
    nodePolicy: agent.nodePolicy ?? null,
    attachedNodeIds: agent.attachedNodeIds ?? [],
    hostExcluded: agent.hostExcluded === true,
    primaryNodeId: agent.primaryNodeId ?? null,
    parentId: independent ? null : (creator ?? labelParent),
    detached: Boolean(creator && !labelParent),
    withoutTools: (agent as { toolAccess?: string }).toolAccess === "none",
  };
}

export function toCapabilityThread(agent: Agent): CapabilityThread {
  return {
    id: agent.id,
    serverId: agent.serverId,
    title: agent.title?.trim() || "Untitled thread",
    provider: agent.provider,
    model: agent.model,
    thinkingOptionId: agent.thinkingOptionId ?? null,
    modeId: agent.currentModeId,
    ...reportedProfile(agent),
    ...nodeBinding(agent),
    browserAccess: findThreadChromeFeature(agent.features)?.value ?? null,
    running: agent.status === "running",
  };
}

function isOpenThread(agent: Agent): boolean {
  return !agent.archivedAt && (agent as { internal?: boolean }).internal !== true;
}

export function buildHostReview(input: {
  serverId: string;
  agents: Iterable<Agent>;
  folderOf: (agent: Agent) => string;
  profiles: readonly AgentProfile[] | null;
  nodes: readonly { nodeId: string; label: string }[];
  nodesLoading: boolean;
  abilities: HostAbilities;
}): HostReview {
  const threads = new Map<string, CapabilityThread>();
  const folders: Record<string, string> = {};
  for (const agent of input.agents) {
    if (!isOpenThread(agent)) continue;
    threads.set(agent.id, toCapabilityThread(agent));
    folders[agent.id] = input.folderOf(agent);
  }
  return {
    serverId: input.serverId,
    ready: input.profiles !== null && !input.nodesLoading,
    abilities: input.abilities,
    reviews: reviewThreads({
      profiles: input.profiles ?? [],
      registeredNodeIds: input.nodes.map((node) => node.nodeId),
      threads,
      hostSharesByDefault: input.abilities.sharesByDefault,
    }),
    folders,
    nodeLabels: Object.fromEntries(input.nodes.map((node) => [node.nodeId, node.label])),
  };
}

/** Reads one Host and hands its review up; a Host is its own component so its hooks stay fixed. */
export function HostReviewCollector(props: {
  serverId: string;
  onChange: (review: HostReview) => void;
}): null {
  const { serverId, onChange } = props;
  const client = useHostRuntimeClient(serverId);
  const agents = useSessionStore((state) => state.sessions[serverId]?.agents);
  const details = useSessionStore((state) => state.sessions[serverId]?.agentDetails);
  const workspaces = useSessionStore((state) => state.sessions[serverId]?.workspaces);
  const features = useSessionStore((state) => state.sessions[serverId]?.serverInfo?.features);
  const { profiles } = useAgentProfiles(serverId);
  const { nodes, loading } = useExecutionNodesSnapshot(serverId, { syncDraftKnownNodes: false });
  const review = useMemo(() => {
    const merged = new Map<string, Agent>();
    for (const agent of agents?.values() ?? []) merged.set(agent.id, agent);
    // A loaded thread's full snapshot carries its browser setting; the list entry may not.
    for (const agent of details?.values() ?? []) {
      const listed = merged.get(agent.id);
      if (listed) merged.set(agent.id, { ...listed, features: agent.features ?? listed.features });
    }
    return buildHostReview({
      serverId,
      agents: merged.values(),
      folderOf: (agent) => {
        const workspace = agent.workspaceId ? workspaces?.get(agent.workspaceId) : undefined;
        return workspace?.projectCustomName || workspace?.projectDisplayName || NO_PROJECT;
      },
      profiles,
      nodes,
      nodesLoading: loading,
      abilities: {
        supportsNodeChanges: client?.supportsExecutionNodesLiveAttach() === true,
        mayChangeNodes: client?.canMutateExecutionNodesLive() === true,
        refusal: client?.executionNodesLiveAttachReason() ?? null,
        supportsSharing: client?.supportsWorkerNodeSharing() === true,
        sharesByDefault: rawFeature(features, "workerNodeSharingDefault"),
        keepsProfileOnBrowserChange: rawFeature(features, "agentFeatureKeepProfile"),
      },
    });
  }, [serverId, client, agents, details, workspaces, features, profiles, nodes, loading]);
  useEffect(() => onChange(review), [review, onChange]);
  return null;
}

type FeatureSetter = (
  agentId: string,
  featureId: string,
  value: unknown,
  options?: { keepProfile?: boolean },
) => Promise<void>;

/** Sends one thread's fix. Rejects with the Host's reason; nothing here interrupts a turn. */
export async function applyFixPlan(plan: FixPlan, abilities: HostAbilities): Promise<void> {
  const client = getHostRuntimeStore().getSnapshot(plan.serverId)?.client;
  if (!client) throw new Error("This Host is not connected.");
  if (plan.nodes) {
    const { nodePolicy, ...nodes } = plan.nodes;
    await client.updateAgent(plan.threadId, {
      ...nodes,
      ...(nodePolicy && abilities.supportsSharing ? { nodePolicy } : {}),
    });
  }
  if (plan.browserAccess !== undefined) {
    if (!abilities.keepsProfileOnBrowserChange) {
      throw new Error("Changing browser access here needs the next Host update.");
    }
    const setFeature = client.setAgentFeature.bind(client) as FeatureSetter;
    await setFeature(plan.threadId, BROWSER_FEATURE_ID, plan.browserAccess, { keepProfile: true });
  }
}
