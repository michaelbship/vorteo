import type { StoredAgentRecord } from "../agent/agent-storage.js";

// Tells the Host a thread was archived, without threading a new dependency
// through every caller of archiveAgentCommand. Keyed by the storage object, so
// two daemons in one process never hear each other.
type Listener = (record: StoredAgentRecord) => void;

const listeners = new WeakMap<object, Listener>();

export function registerThreadArchivedListener(agentStorage: object, listener: Listener): void {
  listeners.set(agentStorage, listener);
}

export function notifyThreadArchived(agentStorage: object, record: StoredAgentRecord): void {
  const listener = listeners.get(agentStorage);
  if (!listener) {
    return;
  }
  try {
    listener(record);
  } catch {
    // A listener never fails the archive it hears about.
  }
}
