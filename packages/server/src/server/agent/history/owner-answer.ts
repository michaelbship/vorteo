import type { SessionCredentialKind } from "../../authorization/index.js";

/**
 * Whether a switch request's `historyLookups` answer counts as the owner's own. Only a socket that
 * proved it knows the daemon password, as the owner, connected to this daemon directly and not on
 * behalf of an agent's shell may answer, as for owner commands. The local credential file is
 * readable by every agent process; service, plugin and hub sessions are not the owner's app; a
 * session routed through a host link carries a credential another daemon saved, which any session
 * there can use. Every other request is treated as a move nobody confirmed.
 *
 * Limit (#525): a process that reads a saved copy of the daemon password is still
 * indistinguishable from the owner's app.
 */
export function admitOwnerHistoryAnswer(caller: {
  principalId: string | null | undefined;
  credential: SessionCredentialKind | null;
  routed: boolean;
  /** Set by the command-line client when an agent's shell runs it. Self-declared. */
  callerAgentId: string | undefined;
}): boolean {
  return (
    caller.principalId === "owner" &&
    caller.credential === "password" &&
    !caller.routed &&
    caller.callerAgentId === undefined
  );
}
