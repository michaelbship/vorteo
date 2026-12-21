/**
 * A fresh id for one structural folder edit (a set-up, a new folder, a removal, a restore or a
 * move). The Host remembers the ids it applied, so a repeat changes nothing.
 */
export function newEditId(): string {
  return typeof globalThis.crypto?.randomUUID === "function"
    ? globalThis.crypto.randomUUID()
    : `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`;
}
