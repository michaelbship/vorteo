import { formatAmount, formatPct, formatResetLabel } from "./format";
import type { ProviderUsage } from "./types";
import { modelAwareLimits } from "./quota-reading";

export { limitingWindow } from "./quota-reading";

/**
 * Keep the model picker useful at a glance without recreating the full usage card. With a model,
 * the reading is that model's, so a used-up model limit does not read as the whole account's.
 */
export function formatProviderUsageSummary(
  usage: ProviderUsage | undefined,
  model?: string | null,
): string | null {
  if (!usage || usage.status !== "available") return null;

  const { window } = modelAwareLimits(usage, model);

  if (window) {
    const reset = formatResetLabel(window.resetsAt);
    return [`${formatPct(window.remainingPct)} left`, reset].filter(Boolean).join(" · ");
  }

  const balance = usage.balances?.find(
    (candidate) => typeof candidate.remaining === "number" && Number.isFinite(candidate.remaining),
  );
  if (!balance || balance.remaining === undefined || balance.remaining === null) return null;
  return `${formatAmount(balance.remaining, balance.unit)} ${balance.label.toLowerCase()} left`;
}

/** A fixed-width version for the trailing edge of compact picker rows. */
export function formatProviderUsageCompactSummary(
  usage: ProviderUsage | undefined,
  model?: string | null,
): string | null {
  if (!usage || usage.status !== "available") return null;

  const { window } = modelAwareLimits(usage, model);
  if (window) {
    const reset = formatResetLabel(window.resetsAt)?.replace(/^(?:resets |resetting )/, "");
    return [formatPct(window.remainingPct), reset].filter(Boolean).join(" · ");
  }

  const balance = usage.balances?.find(
    (candidate) => typeof candidate.remaining === "number" && Number.isFinite(candidate.remaining),
  );
  if (!balance || balance.remaining === undefined || balance.remaining === null) return null;
  return `${formatAmount(balance.remaining, balance.unit)} left`;
}
