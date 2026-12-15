/**
 * Labels that record where a thread has been and who supervised it. They are history: nothing
 * reads them to decide anything. Only the daemon writes them, and each holds the newest fact.
 */
export const HISTORY_LABEL_PREFIX = "vorteo.history.";

/** The workspace a thread lived in before its latest move. */
export const MOVED_FROM_WORKSPACE_LABEL = `${HISTORY_LABEL_PREFIX}moved-from-workspace`;
/** When that move happened, as an ISO instant. */
export const MOVED_AT_LABEL = `${HISTORY_LABEL_PREFIX}moved-at`;
/** The thread that asked for that move. Absent when the owner moved it. */
export const MOVED_BY_LABEL = `${HISTORY_LABEL_PREFIX}moved-by`;
