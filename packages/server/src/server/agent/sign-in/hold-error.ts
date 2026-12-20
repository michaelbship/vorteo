import { isAccountOrderHoldError } from "../account-order/hold-error.js";

/** What a sender is told when the thread's account is signed out. */
export const SIGNED_OUT_HELD_MESSAGE =
  "Not sent: this thread's account is signed out, and its work is held until the owner signs it in again.";

/**
 * A turn the daemon or another agent started was refused because the thread's account is signed
 * out. Nothing reaches the provider, so a dead sign-in costs no further failed turns. The owner's
 * own sends are never refused this way: one of them completing is how the account proves it works.
 */
export class SignedOutHoldError extends Error {
  readonly code = "account_signed_out";

  constructor(readonly account: string) {
    super(SIGNED_OUT_HELD_MESSAGE);
    this.name = "SignedOutHoldError";
  }
}

export function isSignedOutHoldError(error: unknown): error is SignedOutHoldError {
  return error instanceof SignedOutHoldError;
}

/**
 * Either hold on a thread's account: the owner's account order, or a dead sign-in. Automatic
 * senders treat both as "not now" and come back on their next pass.
 */
export function isAccountHoldError(error: unknown): boolean {
  return isAccountOrderHoldError(error) || isSignedOutHoldError(error);
}
