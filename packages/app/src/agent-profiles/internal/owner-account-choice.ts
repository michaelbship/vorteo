import type { LaunchChoices } from "../shared-choices";

/**
 * Marks a launch as the owner's choice of account when it lands on the account the owner
 * pressed in this menu. A press on a profile alone keeps whatever the launch already carries.
 */
export function withPressedAccount(
  choices: LaunchChoices | undefined,
  pressedProvider: string | undefined,
): LaunchChoices | undefined {
  if (!pressedProvider || choices?.provider !== pressedProvider) return choices;
  return { ...choices, chosenByOwner: true };
}

/** The account the owner pressed in the menu for this environment, if any. */
export function pressedAccount(
  accountByServer: Readonly<Record<string, string>>,
  serverId: string | null | undefined,
): string | undefined {
  return accountByServer[serverId ?? ""];
}
