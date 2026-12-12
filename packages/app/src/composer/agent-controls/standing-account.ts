import { resolveProviderType } from "@getpaseo/protocol/provider-preferences";
import { isPayPerUseProvider } from "@/create-agent-preferences/preferences";

/**
 * The owner's standing choice of account for a new thread, as one switch so a later change of
 * mind stays a one-line change. Tests flip it for one case and put it back.
 */
export const standingAccountDecisions: {
  /**
   * DECISION(7e2c9a41), Michael, 11 December: "run-on-gateway". Under "Last used overall", a new
   * thread after one that ran on a pay-per-use account (a model gateway) opens on that account
   * with the remembered profile and is sent with accountChosenByOwner: true, so it runs there; the
   * Account step shows it with "Used last. This account is paid per use."
   * The alternative was "order-decides": only the profile restored, the account left to the start
   * rule and the daemon's account order (no flag, no line).
   */
  remembered: "run-on-gateway" | "order-decides";
} = {
  remembered: "run-on-gateway",
};

/** Why a draft's account is the owner's standing choice; kept in the draft controls only. */
export type StandingReason = "remembered";

export interface StandingAccount {
  provider: string;
  reason: StandingReason;
  /** Sent as accountChosenByOwner: true, so the thread runs on this account. */
  pinned: boolean;
}

/**
 * The account a new thread stands on before the owner presses anything: the remembered
 * pay-per-use account, while the draft can launch on it. A workspace default account no longer
 * counts (Michael, 11 December, b5d1f3a7: dropped as vestigial).
 */
export function standingAccount(input: {
  rememberedAccount: string | undefined;
  offered: readonly string[];
  decisions?: typeof standingAccountDecisions;
}): StandingAccount | undefined {
  const decisions = input.decisions ?? standingAccountDecisions;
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
  return "Used last. This account is paid per use.";
}
