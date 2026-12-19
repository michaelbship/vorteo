import type { ProviderUsage } from "@/provider-usage/types";

/**
 * The usage reading for the thread's account. The host marks a signed-out account's reading with
 * `authRecovery`, so this one reading says whether the thread is held and feeds the reconnect
 * dialog.
 */
export function accountReading(
  providers: readonly ProviderUsage[],
  provider: string | undefined,
): ProviderUsage | undefined {
  if (!provider) return undefined;
  return providers.find((reading) => reading.providerId === provider);
}

/** What the card above the message box says while the thread's account is signed out. */
export function signedOutMessage(account: string, queuedCount: number): string {
  const base = `${account} is signed out. Vorteo stopped sending it work until you reconnect it.`;
  if (queuedCount <= 0) return base;
  const held = queuedCount === 1 ? "1 queued message is" : `${queuedCount} queued messages are`;
  return `${base} ${held} held.`;
}
