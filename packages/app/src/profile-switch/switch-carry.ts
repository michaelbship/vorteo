import { resolveProviderType } from "@getpaseo/protocol/provider-preferences";

export type Providers = Parameters<typeof resolveProviderType>[1];

/** Programs whose one account reaches one company's service, whatever model it runs. */
export const SINGLE_SERVICE_FAMILIES = new Set(["claude", "codex"]);

/** The provider family an account belongs to; an unreadable ancestry counts as its own. */
export function providerVendor(provider: string, providers: Providers | undefined): string {
  try {
    return resolveProviderType(provider, providers ?? {});
  } catch {
    return provider;
  }
}

/**
 * What the switch confirmation says the thread keeps. The whole session moves between accounts
 * of one single-service program; any other move starts a new session from a record of the
 * thread. The daemon decides: a session it cannot move becomes a record, which the confirmation
 * says. An unknown source reads as a record, the claim that promises less.
 */
export function switchCarry(
  sourceProvider: string | null,
  targetProvider: string | null,
  providers: Providers | undefined,
): "session" | "record" {
  if (!sourceProvider || !targetProvider) return "record";
  const to = providerVendor(targetProvider, providers);
  const sameProgram = providerVendor(sourceProvider, providers) === to;
  return sameProgram && SINGLE_SERVICE_FAMILIES.has(to) ? "session" : "record";
}
