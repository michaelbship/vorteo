import {
  chooseNewThreadStart,
  orderedProvidersFromStatus,
  type NewThreadStart,
} from "@/agent-profiles/library/new-thread-start";
import type { UseAccountOrderStatus } from "@/provider-usage/use-account-order";

/** Where a thread starts when nothing is chosen yet, or none while the order loads. */
export function newThreadStartFor(
  accountOrder: Pick<UseAccountOrderStatus, "supported" | "status" | "error">,
  input: {
    lastUsedProfileId?: string;
    availableProfileIds: readonly string[];
    availableProviders: readonly string[];
  },
): NewThreadStart {
  if (accountOrder.supported && !accountOrder.status && !accountOrder.error) {
    return { kind: "none" };
  }
  // The one account order, as the host reports it: rows in the owner's order.
  return chooseNewThreadStart({
    ...input,
    orderedProviders: orderedProvidersFromStatus(accountOrder.status?.rows),
  });
}
