import type { MutableDaemonConfig } from "@getpaseo/protocol/messages";
import { profilePolicyIdentity } from "@getpaseo/protocol/provider-preferences";
import {
  readInstallationSettingsForLaunch,
  type InstallationSettingsReader,
} from "../../execution-installation/settings/admission.js";
import { readProjectPolicy } from "../../execution-installation/settings/project-policies.js";

/** What the project a launch runs in excludes, as local account ids and policy profile ids. */
export interface ProjectExclusions {
  /** Local account ids on this daemon that the project excludes. */
  readonly accounts: readonly string[];
  /** Profile identities the project excludes (profilePolicyIdentity form, and workflow/<id>). */
  readonly profileIds: readonly string[];
  /**
   * The local accounts the installation binds for this server (its shared account definitions,
   * not removed). Only these can launch here; a daemon's own built-in provider entries, which
   * the installation never binds, are refused by the launch check.
   */
  readonly boundAccounts: readonly string[];
}

export type ReadProjectExclusions = (cwd: string) => Promise<ProjectExclusions | null>;

/**
 * The project's exclusions for a launch in `cwd`, read through the same installation settings
 * admission and governing-policy rule the launch check uses (captureLaunchPolicy), so routing
 * never sends a launch to an account that check then refuses. Null outside an installation, or
 * when the read fails: the launch check after routing still applies and reports it.
 */
export async function readProjectExclusions(
  settings: MutableDaemonConfig | undefined,
  reader: InstallationSettingsReader | undefined,
  cwd: string,
): Promise<ProjectExclusions | null> {
  if (!settings?.sharedProviderPreferences?.installation) return null;
  try {
    const authority = await readInstallationSettingsForLaunch(settings, reader);
    if (!authority) return null;
    const policy = await readProjectPolicy(authority, cwd);
    const definitions = authority.settings.providerDefinitions ?? [];
    const accounts = definitions.flatMap((definition) => {
      const local = definition.bindings[authority.serverId];
      return local && policy.providerIds.includes(definition.id) ? [local] : [];
    });
    const boundAccounts = definitions.flatMap((definition) => {
      const local = definition.bindings[authority.serverId];
      return local && !definition.removed ? [local] : [];
    });
    return { accounts, profileIds: policy.profileIds, boundAccounts };
  } catch {
    return null;
  }
}

/** Whether the project excludes this launch's profile, by any identity the launch check uses. */
export function profileExcluded(
  exclusions: ProjectExclusions | null,
  ids: { requested?: string; profileId?: string; workflowId?: string },
): boolean {
  if (!exclusions?.profileIds.length) return false;
  const identities = [ids.requested, ids.profileId]
    .filter((id): id is string => Boolean(id))
    .map(profilePolicyIdentity);
  if (ids.workflowId) identities.push(`workflow/${ids.workflowId}`);
  return identities.some((id) => exclusions.profileIds.includes(id));
}
