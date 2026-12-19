import type { AgentPermissionResponse, AgentSessionConfig } from "./agent-sdk-types.js";

/**
 * The trust hold on a thread brought in from a folder outside Vorteo's own accounts. Earlier messages in such a thread, and instructions its program recorded, were not written
 * in Vorteo, so until the owner lifts the hold the thread stays in the asking mode it was brought
 * in with and takes permission answers only from the owner's own connection, without rule changes.
 */
export class ImportHoldError extends Error {
  readonly code = "import_held";

  constructor(message: string) {
    super(message);
    this.name = "ImportHoldError";
  }
}

/** Refuses any mode but the one the hold keeps. */
export function assertImportHoldMode(
  config: Pick<AgentSessionConfig, "importHold">,
  modeId: string,
) {
  const hold = config.importHold;
  if (hold && modeId !== hold.modeId) {
    throw new ImportHoldError(
      "This thread was brought in from outside Vorteo and keeps asking before it acts until you lift that.",
    );
  }
}

/**
 * A permission answer a held thread accepts: only the owner's, and never one that changes the
 * account's or the project's permission rules.
 */
export function heldPermissionAnswer(
  config: Pick<AgentSessionConfig, "importHold">,
  response: AgentPermissionResponse,
  answeredBy: { ownerAdmitted: boolean },
): AgentPermissionResponse {
  if (!config.importHold) return response;
  if (!answeredBy.ownerAdmitted) {
    throw new ImportHoldError(
      "Only you can answer this thread's permission requests until you lift the hold on it.",
    );
  }
  if (response.behavior !== "allow" || !response.updatedPermissions) return response;
  const { updatedPermissions: _ignored, ...withoutRuleChanges } = response;
  return withoutRuleChanges;
}

/** Whether files may be rewound: never in a thread brought in from a folder, held or not. */
export function importedFromFolder(
  config: Pick<AgentSessionConfig, "importHold" | "importHoldLifted">,
): boolean {
  return Boolean(config.importHold || config.importHoldLifted);
}

/** A switch keeps the hold, and its asking mode, whatever the target profile says. */
export function carryImportHold(
  target: AgentSessionConfig,
  source: Pick<AgentSessionConfig, "importHold" | "importHoldLifted">,
): AgentSessionConfig {
  return {
    ...target,
    ...(source.importHold
      ? { importHold: source.importHold, modeId: source.importHold.modeId }
      : {}),
    ...(source.importHoldLifted ? { importHoldLifted: source.importHoldLifted } : {}),
  };
}
