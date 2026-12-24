import {
  profileRequiresNodeAccessEnforcement,
  type ProfileNodeAccess,
} from "@getpaseo/protocol/agent-profile";

export { profileRequiresNodeAccessEnforcement };

interface AgentProfileCapabilities {
  agentProfiles?: boolean;
  agentConfigApply?: boolean;
  agentProfileNodeAccess?: boolean;
}

export const PROFILE_NODE_ACCESS_UPDATE_MESSAGE =
  "Update this Host daemon to launch or configure profiles with Chat-only or custom node access restrictions.";

export const PROFILE_NODE_ACCESS_UNVERIFIED_MESSAGE =
  "Could not verify this profile's node access rules on this Host. Update the Host daemon or choose another profile.";

export function supportsAgentProfiles(features: AgentProfileCapabilities | undefined): boolean {
  return features?.agentProfiles === true && features.agentConfigApply === true;
}

export function supportsAgentProfileNodeAccess(
  features: Pick<AgentProfileCapabilities, "agentProfileNodeAccess"> | undefined,
): boolean {
  return features?.agentProfileNodeAccess === true;
}

export function assertProfileNodeAccessSupported(
  profile: { nodeAccess?: ProfileNodeAccess } | null | undefined,
  supportsNodeAccess: boolean,
): void {
  if (profileRequiresNodeAccessEnforcement(profile) && !supportsNodeAccess) {
    throw new Error(PROFILE_NODE_ACCESS_UPDATE_MESSAGE);
  }
}
