/**
 * Whether one account (a provider connection) is on in one environment. The app and the daemon
 * both decide with this function, so a switch always shows what the system does.
 *
 * Two kinds of account:
 * - "added": connected in Vorteo (an installation account), or any other configured entry.
 * - "found": a provider's built-in sign-in on that environment, such as the Claude CLI's own login.
 *   Vorteo uses it as it is and never copies, moves or refreshes it.
 *
 * It applies where shared provider definitions exist (installations). A standalone daemon keeps
 * its provider defaults.
 */
export type AccountKind = "added" | "found";

/** "absent" means it is not listed anywhere: a found sign-in nobody chose that is not signed in. */
export type AccountState = "on" | "off" | "absent";

export interface AccountStateInput {
  /** The owner's saved switch (`policy.enabled`); undefined when never chosen. */
  choice: boolean | undefined;
  kind: AccountKind;
  /** Whether its environment reports it signed in and ready; undefined while unknown. */
  signedIn: boolean | undefined;
  removed?: boolean;
  /** Kept out of this environment by an environment exclusion. */
  excluded?: boolean;
}

export function accountState(input: AccountStateInput): AccountState {
  if (input.removed) return "absent";
  if (input.excluded || input.choice === false) return "off";
  if (input.choice === true || input.kind === "added") return "on";
  // A found sign-in nobody chose is used while it is signed in, and is not there otherwise.
  return input.signedIn === true ? "on" : "absent";
}

/**
 * A provider's built-in sign-in on one environment: its local id is its own type and it is not
 * an installation account or a custom provider built on another type.
 */
export function isFoundAccount(
  localId: string,
  entry: { installationAccountId?: string; extends?: string } | undefined,
): boolean {
  return !entry?.installationAccountId && (!entry?.extends || entry.extends === localId);
}
