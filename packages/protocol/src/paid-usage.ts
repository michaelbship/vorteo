import type { ProviderUsage } from "./messages.js";

/**
 * Paid usage beyond the plan that Vorteo can read, per account kind (Settings › Accounts, "When a
 * plan runs out"): OpenAI (Codex) credits while the balance is above 0, and Claude extra usage
 * while its reading says Enabled. Nothing else is readable: Antigravity, Copilot, Grok and
 * opencode report no paid mode Vorteo reads, and gateways are paid on every turn and never take
 * part. Shared by the daemon's launch rules and the app's Accounts screen.
 *
 * Vorteo only reads these; it never turns paid usage on, buys credits or tops them up.
 */
export function paidModeReadable(
  reading: ProviderUsage | undefined,
  providerType: string,
): boolean {
  if (!reading || reading.status !== "available") return false;
  if (providerType === "codex") return hasCreditsBalance(reading);
  if (providerType === "claude")
    return (reading.details ?? []).some(
      ({ id, value }) => id === "extra_usage" && value === "Enabled",
    );
  return false;
}

export function hasCreditsBalance(reading: ProviderUsage | undefined): boolean {
  return (reading?.balances ?? []).some(
    ({ id, remaining }) => id === "credits" && (remaining ?? 0) > 0,
  );
}
