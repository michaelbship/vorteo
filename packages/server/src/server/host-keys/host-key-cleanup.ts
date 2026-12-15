import type { DaemonConfigStore, MutableDaemonConfig } from "../daemon-config-store.js";
import type { InstallationSettingsAdmission } from "../execution-installation/settings/admission.js";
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
 * Local gateway accounts whose definition the admitted installation policy has removed or
 * excludes for this server. A removed or excluded definition only disables the local binding, so
 * without this its key would stay until the coordinator's withdrawal arrived, and that never
 * comes while the coordinator cannot load its own gateway key state.
 */
export function withdrawnGatewayAccounts(
  admission: InstallationSettingsAdmission | null,
): Set<string> {
  const withdrawn = new Set<string>();
  if (!admission) return withdrawn;
  const excluded = admission.settings.resourceExclusions[admission.serverId]?.providerIds ?? [];
  for (const definition of admission.settings.providerDefinitions ?? []) {
    if (definition.accountSetup?.provider !== "gateway") continue;
    const local = definition.bindings[admission.serverId];
    if (local && (definition.removed || excluded.includes(definition.id))) withdrawn.add(local);
  }
  return withdrawn;
}

/**
 * Prunes once now and after every settings change. Each prune asks the settings as they are at
 * the moment it decides on a key, inside the store's lock, so a change notified before an account
 * was added never removes that account's fresh key. Changes that arrive while a prune waits share
 * it. Removal by id, a tombstone, a reload from disk and an installation projection all end in a
 * change, so a key never outlives its account for longer than one change.
 */
export function attachHostKeyCleanup(options: {
  store: Pick<DaemonConfigStore, "get" | "onChange"> &
    Partial<Pick<DaemonConfigStore, "readInstallationSettingsAuthority">>;
  keys: HostKeyStore;
  logger?: CleanupLogger;
}): () => void {
  let queue = Promise.resolve();
  let waiting = false;

  async function prune(): Promise<void> {
    waiting = false;
    // The installation policy is read once, at the first key this prune judges, which is inside
    // the store's lock: a key saved while the policy read waited is judged by the newer policy.
    let withdrawn: Promise<Set<string>> | undefined;
    const readWithdrawn = async () => {
      try {
        return withdrawnGatewayAccounts(
          (await options.store.readInstallationSettingsAuthority?.()) ?? null,
        );
      } catch (error) {
        options.logger?.warn(
          { err: error },
          "The installation policy could not be read for key cleanup",
        );
        return new Set<string>();
      }
    };
    const isConfigured = async (accountId: string) => {
      if (!accountIsConfigured(options.store.get().providers, accountId)) return false;
      withdrawn ??= readWithdrawn();
      return !(await withdrawn).has(accountId);
    };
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
