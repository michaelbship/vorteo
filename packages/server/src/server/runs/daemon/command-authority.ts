import type { ManagedAgent } from "../../agent/agent-manager.js";
import {
  effectiveFeatureValues,
  liveModeId,
  modeAuthority,
  withProviderType,
} from "../../agent/access-ceiling/admit.js";
import { resolveSupervisorTier } from "../../agent/access-ceiling/levels.js";

type Providers = Parameters<typeof withProviderType>[1];

/**
 * Whether a thread already runs any command without asking anybody. A command step of a run is
 * a shell as the daemon's user, so a run with one may start only for such a thread.
 *
 * Certain or no: the access table must place the thread's live mode as unattended, the mode must
 * be the one really applied, and nothing may narrow its tools. A provider the table does not know
 * gets no.
 */
export function runsCommandsFreely(thread: ManagedAgent, providers: Providers): boolean {
  const record = withProviderType(thread, providers);
  if (modeAuthority(record) !== "authoritative") return false;
  const { config } = record;
  if (config.toolAccess === "none") return false;
  // The mode's authority does not look at tools taken away from a Claude thread.
  if (config.providerOptions?.disallowedTools !== undefined) return false;
  const resolved = resolveSupervisorTier(
    {
      provider: record.provider,
      modeId: liveModeId(record),
      featureValues: effectiveFeatureValues(record),
      environment: { kind: "host", id: "self" },
      directory: record.cwd,
    },
    { supervisorModeAuthoritative: true },
  );
  return "tier" in resolved && resolved.tier === "unattended";
}
