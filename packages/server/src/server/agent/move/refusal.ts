export type AgentMoveRefusalCode =
  | "not-found"
  | "archived"
  | "same-workspace"
  | "destination-unavailable"
  | "managed"
  | "protected"
  | "different-folder"
  | "other-project"
  | "changed";

/** A move that was not made. The thread and both workspaces are exactly as they were. */
export class AgentMoveRefusal extends Error {
  constructor(
    readonly code: AgentMoveRefusalCode,
    message: string,
  ) {
    super(message);
    this.name = "AgentMoveRefusal";
  }
}
