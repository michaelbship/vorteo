import { resolveProviderType } from "@getpaseo/protocol/provider-preferences";

type Providers = Parameters<typeof resolveProviderType>[1];

/** Provider families whose clients can carry a native session to another account. */
const SESSION_CARRYING_FAMILIES = new Set(["claude", "codex"]);

/** The provider family an account belongs to, or null when its ancestry cannot be read. */
function providerFamily(provider: string, providers: Providers): string | null {
  try {
    return resolveProviderType(provider, providers);
  } catch {
    return null;
  }
}

/**
 * What the switch confirmation says the thread keeps. Each outcome is claimed only on positive
 * evidence: the whole session for two accounts of one family whose clients can carry it, on a
 * host that advertises the carry; a record for two accounts of different families, or of a
 * family whose clients cannot carry, which no daemon carries. Anything else is unknown: a host without the flag, a missing source provider,
 * or account ancestry that has not loaded or cannot be read. The daemon still decides; a session
 * it cannot move becomes a record, which the confirmation says.
 */
export function switchCarry(
  sourceProvider: string | null | undefined,
  targetProvider: string | null | undefined,
  /** The daemon config's account ancestry; null until the config has loaded. */
  providers: Providers | null,
  hostCarries: boolean,
): "session" | "record" | "unknown" {
  if (!sourceProvider || !targetProvider || !providers) return "unknown";
  const from = providerFamily(sourceProvider, providers);
  const to = providerFamily(targetProvider, providers);
  if (!from || !to) return "unknown";
  if (from !== to || !SESSION_CARRYING_FAMILIES.has(to)) return "record";
  return hostCarries ? "session" : "unknown";
}
