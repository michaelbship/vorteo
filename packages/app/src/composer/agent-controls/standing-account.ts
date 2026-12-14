import { resolveProviderType } from "@getpaseo/protocol/provider-preferences";
import { isPayPerUseProvider } from "@/create-agent-preferences/preferences";

/**
 * The owner's standing choices of account for a new thread. Each is one switch, in this one
 * object, so that changing a pending decision is a one-line change. Tests flip a switch for one
 * case and put it back.
 */
export const standingAccountDecisions: {
  /**
   * DECISION-PENDING(7e2c9a41): under "Last used overall", a new thread after one that ran on a
   * pay-per-use account (a model gateway).
   * - "run-on-gateway" (built, the coordinator's recommendation): the draft opens on that account
   *   with the remembered profile and is sent with accountChosenByOwner: true, so it runs there.
   *   The Account step shows it with "Used last. This account is paid per use."
   * - "order-decides": only the profile is restored; the account is left to the start rule and the
   *   daemon's account order (no flag, no line), as before this change.
   */
  remembered: "run-on-gateway" | "order-decides";
  /**
   * DECISION-PENDING(b5d1f3a7): a new thread in a workspace with a default account.
   * - "default-wins" (built, the coordinator's recommendation): the draft opens on the workspace
   *   default and is sent with accountChosenByOwner: true, so it runs there. A pay-per-use default
   *   shows "This workspace's default account. This account is paid per use."
   * - "order-only": the draft still opens on the workspace default and the Account step shows it
   *   selected, with no line; it is sent without the flag, so the daemon's account order decides
   *   where it runs, and the thread then shows the account it actually ran on. As built, the
   *   screen would show an account the thread may not run on, so choosing "order-only" also needs
   *   a follow-up: the draft stops pre-selecting that account, or shows it as a suggestion only.
   * - Not built, "default first, then my order": try the workspace default first and fall back
   *   along the account order. The request has no way to say that today (accountChosenByOwner
   *   pins; its absence hands the whole choice to the order), so it needs a new, non-pinning
   *   preferred-account field on the create request and the daemon's routing to honour it: a
   *   protocol and server change with its own rollback check.
   */
  workspaceDefault: "default-wins" | "order-only";
} = {
  remembered: "run-on-gateway",
  workspaceDefault: "default-wins",
};

/** Why a draft's account is the owner's standing choice; kept in the draft controls only. */
export type StandingReason = "workspace-default" | "remembered";

export interface StandingAccount {
  provider: string;
  reason: StandingReason;
  /** Sent as accountChosenByOwner: true, so the thread runs on this account. */
  pinned: boolean;
}

/**
 * The account a new thread stands on before the owner presses anything. The workspace default
 * wins over the remembered pay-per-use account. Each counts only while the draft can launch on it.
 */
export function standingAccount(input: {
  workspaceAccount: string | null | undefined;
  rememberedAccount: string | undefined;
  offered: readonly string[];
  decisions?: typeof standingAccountDecisions;
}): StandingAccount | undefined {
  const decisions = input.decisions ?? standingAccountDecisions;
  if (input.workspaceAccount && input.offered.includes(input.workspaceAccount)) {
    return {
      provider: input.workspaceAccount,
      reason: "workspace-default",
      pinned: decisions.workspaceDefault === "default-wins",
    };
  }
  if (
    decisions.remembered === "run-on-gateway" &&
    input.rememberedAccount &&
    input.offered.includes(input.rememberedAccount)
  ) {
    return { provider: input.rememberedAccount, reason: "remembered", pinned: true };
  }
  return undefined;
}

/**
 * The profile and account a new thread starts on, and the standing choice it pins, if any. The
 * remembered profile runs on the standing account when it fits there, else `fallback` (that
 * account's default profile) decides.
 */
export function startTarget(input: {
  remembered: string | undefined;
  choice: StandingAccount | undefined;
  fits: (profileId: string, account: string) => boolean;
  fallback: () => { id: string; provider: string | undefined } | undefined;
}):
  | { target: { id: string; provider: string | undefined }; pin: StandingAccount | undefined }
  | undefined {
  const { remembered, choice } = input;
  const target =
    remembered && (!choice || input.fits(remembered, choice.provider))
      ? { id: remembered, provider: choice?.provider }
      : input.fallback();
  if (!target) return undefined;
  const pin = choice?.pinned && target.provider === choice.provider ? choice : undefined;
  return { target, pin };
}

/** A profile fits an account when it names that account or, shared, the account's type. */
export function profileFitsAccount(
  row: { id: string; provider: string } | undefined,
  account: string,
  providers: Parameters<typeof resolveProviderType>[1],
): boolean {
  if (!row) return false;
  return row.provider === account || resolveProviderType(account, providers) === row.provider;
}

/** The short line under the Account step for a pinned pay-per-use standing account. */
export function standingAccountNote(standing: {
  provider: string;
  reason: StandingReason;
}): string | undefined {
  if (!isPayPerUseProvider(standing.provider)) return undefined;
  return standing.reason === "remembered"
    ? "Used last. This account is paid per use."
    : "This workspace's default account. This account is paid per use.";
}
