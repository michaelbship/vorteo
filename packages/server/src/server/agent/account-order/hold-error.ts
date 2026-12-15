/** What a sender is told when the owner's account order holds its turn. */
export const ACCOUNT_ORDER_HELD_MESSAGE =
  "Not sent: the account would bill paid usage and the thread is held.";

/**
 * The reservation's money check refused a turn: the thread is on an account the owner's order
 * chose, and that account's newest reading would bill paid usage. Every caller turns it into its
 * existing "not now" path; nothing reaches the provider.
 */
export class AccountOrderHoldError extends Error {
  readonly code = "account_order_hold";

  constructor(
    readonly account: string,
    readonly billingCause: "plan" | "extra-usage" | "unknown",
  ) {
    super(ACCOUNT_ORDER_HELD_MESSAGE);
    this.name = "AccountOrderHoldError";
  }
}

export function isAccountOrderHoldError(error: unknown): error is AccountOrderHoldError {
  return error instanceof AccountOrderHoldError;
}
