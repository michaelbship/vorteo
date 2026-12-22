import type { Logger } from "pino";
import { resolveProfileNodeAccess } from "@getpaseo/protocol/agent-profile";
import type { AgentProfile } from "@getpaseo/protocol/messages";
import type { ExecutionNodeRegistry } from "../../nodes/registry.js";
import type { AgentSessionConfig } from "../agent-sdk-types.js";

// Execution Nodes a new thread starts with. The create request's Node fields go through
// resolveThreadExecutionNodeBinding and validateAndPinCreateNodes. A profile's `nodeAccess`
// is only a starting selection: applyProfileNodeSelection turns it into the same request
// fields the app's Node picker sends and passes them through the same two functions.

function normalizeNodeIds(ids: readonly string[] | undefined, primaryNodeId?: string): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of ids ?? []) {
    const trimmed = raw.trim();
    if (trimmed && !seen.has(trimmed)) {
      seen.add(trimmed);
      out.push(trimmed);
    }
  }
  if (primaryNodeId && !seen.has(primaryNodeId)) {
    out.unshift(primaryNodeId);
  }
  return out;
}

export async function validateAndPinCreateNodes(
  nodeIds: readonly string[],
  registry: Pick<ExecutionNodeRegistry, "listNodes">,
  inheritedFingerprints?: Record<string, string>,
  allowDropUnknown = false,
): Promise<{
  attachedNodeIds: string[];
  fingerprints: Record<string, string>;
  droppedUnknownNodeIds: string[];
}> {
  const registered = await registry.listNodes();
  const byId = new Map(registered.map((node) => [node.nodeId, node.fingerprint]));
  const unknown = nodeIds.filter((id) => !byId.has(id));
  if (unknown.length > 0 && !allowDropUnknown) {
    throw new Error(`Unknown execution node(s): ${unknown.join(", ")}`);
  }
  const surviving = allowDropUnknown ? nodeIds.filter((id) => byId.has(id)) : [...nodeIds];
  const fingerprints: Record<string, string> = {};
  for (const id of surviving) {
    // Preserve parent's pinned fingerprint for child threads so a child never silently re-pins
    // a replaced certificate; root threads capture the live registered fingerprint.
    const fp = inheritedFingerprints?.[id] ?? byId.get(id);
    if (fp) fingerprints[id] = fp;
  }
  return {
    attachedNodeIds: surviving,
    fingerprints,
    droppedUnknownNodeIds: allowDropUnknown ? unknown : [],
  };
}

function inheritCallerExecutionNodeBinding(callerConfig?: {
  attachedNodeIds?: readonly string[];
  primaryNodeId?: string;
  hostExcluded?: boolean;
}): { attachedNodeIds?: string[]; primaryNodeId?: string; hostExcluded?: boolean } {
  if (callerConfig === undefined) {
    return {};
  }
  const callerAttached = Array.isArray(callerConfig.attachedNodeIds)
    ? callerConfig.attachedNodeIds
    : [];
  const callerSet = new Set(callerAttached);
  const primaryNodeId =
    callerConfig.primaryNodeId && callerSet.has(callerConfig.primaryNodeId)
      ? callerConfig.primaryNodeId
      : undefined;
  return {
    attachedNodeIds: [...callerAttached],
    ...(primaryNodeId ? { primaryNodeId } : {}),
    ...(callerConfig.hostExcluded ? { hostExcluded: true } : {}),
  };
}

function scopeExplicitExecutionNodeBinding(
  normalized: string[],
  requestedPrimary: string | undefined,
  callerAttached: readonly string[],
  hostExcluded?: boolean,
): { attachedNodeIds: string[]; primaryNodeId?: string; hostExcluded?: boolean } {
  const callerSet = new Set(callerAttached);
  const scoped = normalized.filter((id) => callerSet.has(id));
  if (normalized.length > 0 && scoped.length === 0) {
    throw new Error("Requested execution nodes are outside the caller's attached node scope");
  }
  const primary =
    requestedPrimary && callerSet.has(requestedPrimary) ? requestedPrimary : undefined;
  return {
    attachedNodeIds: scoped,
    ...(primary ? { primaryNodeId: primary } : {}),
    ...(hostExcluded ? { hostExcluded: true } : {}),
  };
}

export function resolveThreadExecutionNodeBinding(
  request: {
    attachedNodeIds?: readonly string[];
    primaryNodeId?: string;
    hostExcluded?: boolean;
  },
  callerConfig?: {
    attachedNodeIds?: readonly string[];
    primaryNodeId?: string;
    hostExcluded?: boolean;
  },
): { attachedNodeIds?: string[]; primaryNodeId?: string; hostExcluded?: boolean } {
  const requestedPrimary = request.primaryNodeId?.trim() || undefined;
  const effectiveHostExcluded = Boolean(request.hostExcluded || callerConfig?.hostExcluded);
  if (!requestedPrimary && request.attachedNodeIds === undefined) {
    const inherited = inheritCallerExecutionNodeBinding(callerConfig);
    return {
      ...inherited,
      ...(effectiveHostExcluded ? { hostExcluded: true } : {}),
    };
  }

  const normalized = normalizeNodeIds(request.attachedNodeIds, requestedPrimary);
  // Any non-undefined callerConfig represents a parent agent (including restored/legacy
  // parents whose attachedNodeIds field is absent); require affirmative parent authorization.
  if (callerConfig !== undefined) {
    const callerAttached = Array.isArray(callerConfig.attachedNodeIds)
      ? callerConfig.attachedNodeIds
      : [];
    return scopeExplicitExecutionNodeBinding(
      normalized,
      requestedPrimary,
      callerAttached,
      effectiveHostExcluded,
    );
  }

  if (request.attachedNodeIds !== undefined && normalized.length === 0) {
    return {
      attachedNodeIds: [],
      ...(effectiveHostExcluded ? { hostExcluded: true } : {}),
    };
  }

  return {
    ...(normalized.length ? { attachedNodeIds: normalized } : {}),
    ...(requestedPrimary ? { primaryNodeId: requestedPrimary } : {}),
    ...(effectiveHostExcluded ? { hostExcluded: true } : {}),
  };
}
type NodeBindingFields = Pick<
  AgentSessionConfig,
  "attachedNodeIds" | "attachedNodeFingerprints" | "primaryNodeId" | "hostExcluded"
>;

/** What a profile's optional `nodeAccess` asks a new thread to start with. */
export type ProfileNodeSelection =
  | { kind: "chat-only" }
  | { kind: "nodes"; attachedNodeIds: string[]; primaryNodeId?: string; hostExcluded?: boolean };

/** Null when the profile says nothing about Nodes: the launch keeps today's behaviour. */
export function profileNodeSelection(
  profile: Pick<AgentProfile, "nodeAccess"> | undefined,
): ProfileNodeSelection | null {
  if (!profile?.nodeAccess) return null;
  const resolved = resolveProfileNodeAccess(profile.nodeAccess);
  if (resolved.mode === "none") return { kind: "chat-only" };
  return {
    kind: "nodes",
    attachedNodeIds: resolved.nodeIds,
    ...(resolved.primaryNodeId ? { primaryNodeId: resolved.primaryNodeId } : {}),
    // Home off is a preference for where work runs, not a fence (see hostExcluded).
    ...(resolved.includeMainHost ? {} : { hostExcluded: true }),
  };
}

/** Who is starting the thread, as far as its Nodes are concerned. */
export interface ProfileNodeLaunch {
  /** The request carried its own Node fields, even an empty list. They win over the profile. */
  explicit: boolean;
  /** The thread starting this one, read at launch time. Null for a top-level start. */
  caller: { id: string; config: NodeBindingFields } | null;
  /** A direct, password-authenticated owner app session (canMutateExecutionNodes). */
  ownerApp: boolean;
  /**
   * The owner, or an agent starting a helper. Anyone else is refused a chat-only profile, as an
   * explicit request without tools is (session.assertMayRequestToolAccess): service grants may
   * reach only threads without tools, so only the owner and agents make them.
   */
  mayStartWithoutTools: boolean;
}

function withoutNodes(config: AgentSessionConfig): AgentSessionConfig {
  const next = { ...config };
  delete next.nodeSelectionAtCreate;
  delete next.attachedNodeIds;
  delete next.attachedNodeFingerprints;
  delete next.primaryNodeId;
  return next;
}

function markWorkerNodeSelection(
  config: AgentSessionConfig,
  caller: ProfileNodeLaunch["caller"],
): AgentSessionConfig {
  return caller ? { ...config, nodeSelectionAtCreate: true } : config;
}

/** The profile's list cut to the Nodes the caller holds now, and only its primary among them. */
function scopeToCaller(
  selection: Extract<ProfileNodeSelection, { kind: "nodes" }>,
  caller: NonNullable<ProfileNodeLaunch["caller"]>,
  profileId: string | undefined,
  logger: Pick<Logger, "info">,
): { attachedNodeIds: string[]; primaryNodeId?: string; hostExcluded?: boolean } {
  const held = new Set(caller.config.attachedNodeIds ?? []);
  const dropped = selection.attachedNodeIds.filter((id) => !held.has(id));
  if (dropped.length > 0) {
    logger.info(
      { profileId, callerAgentId: caller.id, droppedNodeIds: dropped },
      "Profile Node selection cut to the Nodes the starting thread holds",
    );
  }
  return {
    attachedNodeIds: selection.attachedNodeIds.filter((id) => held.has(id)),
    ...(selection.primaryNodeId && held.has(selection.primaryNodeId)
      ? { primaryNodeId: selection.primaryNodeId }
      : {}),
    ...(selection.hostExcluded ? { hostExcluded: true } : {}),
  };
}

async function pinProfileNodes(
  ids: string[],
  registry: Pick<ExecutionNodeRegistry, "listNodes"> | undefined,
  caller: ProfileNodeLaunch["caller"],
  profile: AgentProfile | undefined,
): Promise<Awaited<ReturnType<typeof validateAndPinCreateNodes>>> {
  if (!registry) throw new Error("Execution node registry is unavailable on this daemon.");
  try {
    return await validateAndPinCreateNodes(
      ids,
      registry,
      caller?.config.attachedNodeFingerprints,
      caller !== null,
    );
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    throw new Error(
      `The profile "${profile?.name ?? profile?.id}" selects execution nodes this Host cannot use. ${reason}`,
      { cause: error },
    );
  }
}

/**
 * Applies the launch profile's `nodeAccess` to a new thread. Order of say, highest first: an
 * explicit Node list in the request (even empty), then the profile, then the caller's default.
 * The profile is the object the launch already resolved (`profileLaunch.profile`), never a
 * second read. A thread started by another thread never gets more than that thread holds now:
 * the profile's list is cut to the caller's Nodes and takes the caller's pins, and an empty
 * overlap starts the thread with zero Nodes. A top-level start from anything but the owner's
 * app does not get the profile's Nodes, the same rule as an explicit list (N4).
 */
export async function applyProfileNodeSelection(input: {
  config: AgentSessionConfig;
  launch: ProfileNodeLaunch;
  registry: Pick<ExecutionNodeRegistry, "listNodes"> | undefined;
  logger: Pick<Logger, "info">;
}): Promise<AgentSessionConfig> {
  const { config, launch, registry, logger } = input;
  const profile = config.profileLaunch?.profile;
  const selection = profileNodeSelection(profile);
  // Narrowing only: no tools, and no Nodes to run them on.
  if (selection?.kind === "chat-only") {
    if (!launch.mayStartWithoutTools)
      throw new Error("Only the owner can create a thread without tools.");
    return { ...withoutNodes(config), toolAccess: "none" };
  }
  if (launch.explicit) return markWorkerNodeSelection(config, launch.caller);
  if (!selection) return config;
  if (!launch.caller && !launch.ownerApp) {
    logger.info(
      { profileId: profile?.id, nodeCount: selection.attachedNodeIds.length },
      "Profile Node selection not applied: only the owner's app or a thread holding the Nodes can start one with them",
    );
    return withoutNodes(config);
  }
  const request = launch.caller
    ? scopeToCaller(selection, launch.caller, profile?.id, logger)
    : selection;
  const binding = resolveThreadExecutionNodeBinding(request, launch.caller?.config);
  const next = markWorkerNodeSelection(
    { ...withoutNodes(config), attachedNodeIds: [] },
    launch.caller,
  );
  if (binding.hostExcluded) next.hostExcluded = true;
  const ids = binding.attachedNodeIds ?? [];
  if (ids.length === 0) return next;
  const pinned = await pinProfileNodes(ids, registry, launch.caller, profile);
  next.attachedNodeIds = pinned.attachedNodeIds;
  if (Object.keys(pinned.fingerprints).length > 0)
    next.attachedNodeFingerprints = pinned.fingerprints;
  if (binding.primaryNodeId && pinned.attachedNodeIds.includes(binding.primaryNodeId))
    next.primaryNodeId = binding.primaryNodeId;
  return next;
}
