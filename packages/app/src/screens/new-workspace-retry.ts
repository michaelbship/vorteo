import type { AgentSessionConfig } from "@getpaseo/protocol/agent-types";

/**
 * A launch config as the app sends it: the daemon's request schema also accepts the owner's pick
 * of account for this one launch (COMPAT(accountChosenByOwner) in the protocol messages), which
 * the shared session config type does not name.
 */
export type LaunchConfig = AgentSessionConfig & { accountChosenByOwner?: boolean };

/**
 * A retry from the workspace tab after the first agent failed. The tab's draft does not carry
 * the owner's pick of account, so a retry on the account the owner picked keeps that pick; a
 * retry on another account carries only what the tab chose.
 */
export function retryAgentConfig(
  initial: LaunchConfig | undefined,
  request: LaunchConfig,
  cwd: string,
): LaunchConfig {
  const keepPick = initial?.accountChosenByOwner === true && request.provider === initial.provider;
  return { ...request, cwd, ...(keepPick ? { accountChosenByOwner: true } : {}) };
}
