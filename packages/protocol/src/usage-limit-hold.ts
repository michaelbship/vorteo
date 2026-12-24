// Kept free of Zod, so the daemon client and the shared worker rules load without schemas.
import type { UsageLimitHold } from "./usage-limit.js";

/**
 * Whether a thread is actively waiting on a usage limit and scheduled to resume automatically
 * (not released, not opted out by the owner, and not given up after repeated limits), or
 * paused alongside its team via `quotaPausedAt`.
 */
export function hasActiveUsageLimitHold(input: {
  usageLimitHold?: Pick<UsageLimitHold, "releasedAt" | "optOut" | "gaveUp"> | null;
  quotaPausedAt?: string | null;
}): boolean {
  const hold = input.usageLimitHold;
  if (hold && !hold.releasedAt) {
    return !hold.optOut && !hold.gaveUp;
  }
  return Boolean(input.quotaPausedAt);
}
