import {
  THREAD_FOLDER_ID_LABEL,
  THREAD_FOLDER_ID_MAX_LENGTH,
  getThreadFolderId,
} from "@getpaseo/protocol/agent-labels";
import type { SidebarStateChange } from "@getpaseo/protocol/sidebar-state";
import { isOwnerAppClient } from "./lead-launch/fence.js";

/*
 * Who may file a thread in a sidebar folder, and who may say where threads start. Anything not
 * allowed here is refused. A folder grants nothing: it only says where a thread is listed.
 *
 * | #   | Caller and request                                                    | Result  | Where |
 * | --- | --------------------------------------------------------------------- | ------- | ----- |
 * | F1  | The owner's app sets or clears the folder label with a thread update  | Allow   | session, reserved-label check |
 * | F2  | A command line, service, plugin or hub client sends the folder label  | Refuse  | session, reserved-label check |
 * | F3  | An agent sends the folder label in `labels` on a tool call            | Refuse  | agent tools, reserved-label check |
 * | F4  | An agent creates a thread and names no folder                         | The new thread takes the caller's folder, or none | folderLabelForNewThread |
 * | F5  | An agent creates a thread and names a folder                          | Allow   | folderLabelForNewThread |
 * | F6  | An agent files itself or a thread whose recorded creator it is        | Allow   | assertAgentMayFileThread |
 * | F7  | An agent files any other thread, or one that cannot be found          | Refuse  | assertAgentMayFileThread |
 * | F8  | The calling agent is not a loaded thread                              | Refuse  | assertAgentMayFileThread; create paths refuse it already |
 * | F9  | The folder id is not a string, or is longer than 200 characters       | Refuse; an empty string is the top level | parseFolderIdArgument |
 * | F10 | The folder id names no folder (removed, or its Host is off)           | Stored as given; readers follow forwards or show the top level | not checked here |
 * | F11 | The owner files an archived or stored thread                          | Allow, as F1; a label write reaches stored records | session |
 * | F12 | Anyone but the owner's app, as the owner, sets a place                | Those keys are dropped; the rest of the change applies | withoutUnpermittedSidebarPlaces |
 * | F13 | An agent removes, renames or archives a folder                        | Not offered as a tool | — |
 * | F14 | A tool call with no calling agent names a folder                      | Allow, as for every reserved label | agent tools |
 *
 * Every agent row rests on `callerAgentId`, which the caller declares itself (#525). The creator
 * in F6 is the daemon-recorded `createdByAgentId`, never the parent label an agent can edit.
 */

export class ThreadFolderRefusal extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ThreadFolderRefusal";
  }
}

/** Row F9. Returns the trimmed id, where an empty string is the top level. */
export function parseFolderIdArgument(folderId: unknown): string {
  if (typeof folderId !== "string") throw new ThreadFolderRefusal("folderId must be a string.");
  if (folderId.length > THREAD_FOLDER_ID_MAX_LENGTH)
    throw new ThreadFolderRefusal(
      `folderId must be ${THREAD_FOLDER_ID_MAX_LENGTH} characters or fewer.`,
    );
  return folderId.trim();
}

/** Rows F6 to F8, for an agent that names a folder for an existing thread. */
export function assertAgentMayFileThread(input: {
  callerAgentId: string;
  callerLoaded: boolean;
  target: { id: string; createdByAgentId?: string | null } | null | undefined;
}): void {
  if (!input.callerLoaded)
    throw new ThreadFolderRefusal(`Caller agent ${input.callerAgentId} is not running.`);
  const target = input.target;
  if (
    target &&
    (target.id === input.callerAgentId || target.createdByAgentId === input.callerAgentId)
  )
    return;
  throw new ThreadFolderRefusal("You can file only yourself or a thread you created in a folder.");
}

/**
 * Rows F4 and F5, for both create paths. Returns the folder to record, `null` to record none, or
 * `undefined` to leave `labels` as sent: a folder label that reached here came from the owner's
 * app, because every other sender was refused earlier (F1 to F3).
 */
export function folderLabelForNewThread(input: {
  folderId?: string;
  labels?: Record<string, string>;
  callerLabels?: Record<string, unknown> | null;
}): string | null | undefined {
  if (input.folderId !== undefined) return parseFolderIdArgument(input.folderId) || null;
  if (input.labels && Object.hasOwn(input.labels, THREAD_FOLDER_ID_LABEL)) return undefined;
  return getThreadFolderId(input.callerLabels) ?? undefined;
}

/** Row F12. A place decides where agents start, so only the owner's app, as the owner, sets one. */
export function mayWriteSidebarPlaces(session: {
  clientType: string | undefined;
  principalId: string | null | undefined;
}): boolean {
  return isOwnerAppClient(session.clientType) && session.principalId === "owner";
}

/** Row F12. Drops the place keys from a change its sender may not make; the rest still applies. */
export function withoutUnpermittedSidebarPlaces(
  change: SidebarStateChange,
  permitted: boolean,
): SidebarStateChange {
  if (permitted) return change;
  if (change.type === "initialize") {
    const { folderPlaces: _folderPlaces, startingPlaces: _startingPlaces, ...state } = change.state;
    return { type: "initialize", state };
  }
  const { folderPlaces: _folderPlaces, startingPlaces: _startingPlaces, ...patch } = change.patch;
  return { type: "patch", patch };
}
