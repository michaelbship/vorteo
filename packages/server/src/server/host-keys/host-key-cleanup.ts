import type { DaemonConfigStore, MutableDaemonConfig } from "../daemon-config-store.js";
import type { HostKeyStore } from "./host-key-store.js";

interface CleanupLogger {
  warn(bindings: Record<string, unknown>, message: string): void;
}

/** Whether settings hold this account and it is not tombstoned. */
export function accountIsConfigured(
  providers: MutableDaemonConfig["providers"],
  accountId: string,
): boolean {
  return Object.hasOwn(providers, accountId) && providers[accountId]?.removed !== true;
}

/**
 * Prunes once now and after every settings change. Each prune asks the settings as they are at
 * the moment it decides on a key, inside the store's lock, so a change notified before an account
 * was added never removes that account's fresh key. Changes that arrive while a prune waits share
 * it. Removal by id, a tombstone, a reload from disk and an installation projection all end in a
 * change, so a key never outlives its account for longer than one change.
 */
export function attachHostKeyCleanup(options: {
  store: Pick<DaemonConfigStore, "get" | "onChange">;
  keys: HostKeyStore;
  logger?: CleanupLogger;
}): () => void {
  let queue = Promise.resolve();
  let waiting = false;

  function isConfigured(accountId: string): boolean {
    return accountIsConfigured(options.store.get().providers, accountId);
  }

  async function prune(): Promise<void> {
    waiting = false;
    try {
      await options.keys.prune(isConfigured);
    } catch (error) {
      // A folder that is a link or another user's is refused; the daemon keeps running.
      options.logger?.warn({ err: error }, "The host key store could not be checked");
    }
  }

  function schedule(): void {
    if (waiting) return;
    waiting = true;
    queue = queue.then(prune);
  }

  void options.keys.protect().catch((error: unknown) => {
    options.logger?.warn({ err: error }, "The host key folder could not be checked for backups");
  });
  schedule();
  return options.store.onChange(() => schedule());
}
