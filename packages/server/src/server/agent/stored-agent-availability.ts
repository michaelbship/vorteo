import type pino from "pino";
import type { AgentProvider } from "./agent-sdk-types.js";
import type { StoredAgentRecord } from "./agent-storage.js";

export interface StoredAgentAvailabilityBatch {
  records: readonly StoredAgentRecord[];
  /** The providers turned on when this pass started; every client projects against this set. */
  enabledProviders: ReadonlySet<AgentProvider>;
  /** Aborted on shutdown: nothing more is read or sent. */
  signal: AbortSignal;
}

export interface StoredAgentAvailabilityDeps {
  /** The providers a stored thread can run on now: registered and turned on. */
  listEnabledProviderIds(): readonly AgentProvider[];
  listStoredRecords(): Promise<readonly StoredAgentRecord[]>;
  /** A loaded thread reports its own state; only threads that are not loaded are re-sent. */
  isLive(agentId: string): boolean;
  /** Re-sends these threads to every connected client. Resolves to the providers that failed. */
  publish(batch: StoredAgentAvailabilityBatch): Promise<ReadonlySet<AgentProvider>>;
  logger: pino.Logger;
}

export interface StoredAgentAvailability {
  /**
   * Compares the turned-on providers with the last check and re-sends the stored threads whose
   * provider was turned on, off, added or removed since, plus any that failed to send before.
   * Never throws or rejects.
   */
  refresh(): Promise<void>;
  /** Stops for good: no further storage reads or sends, including a pass already running. */
  close(): void;
}

/**
 * Keeps clients' providerUnavailable flags current. A stored thread's flag is set when it is
 * projected; without this, a client keeps a flag from before an account was turned on or off, or
 * from before plugin providers finished registering, until it reloads.
 *
 * Changes coalesce to the final state: flips that arrive while a pass runs are sent by one more
 * pass, which projects against the providers turned on when it starts. A quick off and on can
 * therefore reach clients as on alone, never as a stale off.
 */
export function createStoredAgentAvailability(
  deps: StoredAgentAvailabilityDeps,
): StoredAgentAvailability {
  const shutdown = new AbortController();
  let known = new Set(readEnabled() ?? []);
  /** Providers whose threads the next pass sends. */
  let pending = new Set<AgentProvider>();
  /** Providers whose last send failed; the next refresh sends them again. */
  const retry = new Set<AgentProvider>();
  let running: Promise<void> | null = null;

  function readEnabled(): Set<AgentProvider> | null {
    try {
      return new Set(deps.listEnabledProviderIds());
    } catch (error) {
      deps.logger.warn({ err: error }, "Could not read which providers are turned on");
      return null;
    }
  }

  async function sendPass(changed: ReadonlySet<AgentProvider>): Promise<void> {
    const enabledProviders = readEnabled();
    if (!enabledProviders) {
      for (const provider of changed) retry.add(provider);
      return;
    }
    try {
      const stored = await deps.listStoredRecords();
      if (shutdown.signal.aborted) return;
      const records = stored.filter(
        (record) =>
          changed.has(record.provider) &&
          !record.internal &&
          !record.archivedAt &&
          !deps.isLive(record.id),
      );
      if (records.length === 0) return;
      const failed = await deps.publish({ records, enabledProviders, signal: shutdown.signal });
      for (const provider of failed) retry.add(provider);
    } catch (error) {
      for (const provider of changed) retry.add(provider);
      deps.logger.warn(
        { err: error, providers: [...changed] },
        "Could not refresh stored threads after a provider was turned on or off",
      );
    }
  }

  async function drain(): Promise<void> {
    while (pending.size > 0 && !shutdown.signal.aborted) {
      const changed = pending;
      pending = new Set();
      await sendPass(changed);
    }
  }

  function schedule(): Promise<void> {
    running ??= drain().finally(() => {
      running = null;
      // A flip that arrived as the last pass finished still gets its pass.
      if (pending.size > 0 && !shutdown.signal.aborted) void schedule();
    });
    return running;
  }

  function refresh(): Promise<void> {
    if (shutdown.signal.aborted) return Promise.resolve();
    const current = readEnabled();
    if (!current) return running ?? Promise.resolve();
    for (const provider of current) if (!known.has(provider)) pending.add(provider);
    for (const provider of known) if (!current.has(provider)) pending.add(provider);
    known = current;
    for (const provider of retry) pending.add(provider);
    retry.clear();
    if (pending.size === 0) return running ?? Promise.resolve();
    return schedule();
  }

  function close(): void {
    shutdown.abort();
    pending.clear();
    retry.clear();
  }

  return { refresh, close };
}
