import { stat } from "node:fs/promises";

const MAX_ENTRIES = 256;

interface CachedProbe<T> {
  identity: string;
  value: T;
  expiresAt: number;
}

interface InFlightProbe<T> {
  promise: Promise<T>;
  controller: AbortController;
  /** Waiters that can still abort; Infinity once a waiter without a signal joins. */
  abortableWaiters: number;
}

export interface ProbeCacheRead<T> {
  key: string;
  /** What the answer depends on, read before probing; null when it cannot be read, so nothing is cached. */
  identity: () => Promise<string | null>;
  probe: (signal: AbortSignal) => Promise<T>;
  isCacheable?: (value: T) => boolean;
  signal?: AbortSignal;
}

export interface ProbeCache<T> {
  read(input: ProbeCacheRead<T>): Promise<T>;
}

/**
 * Caches spawned probes while what they depend on is unchanged, up to `ttlMs` as a backstop.
 * Concurrent reads of one key share one probe, which is aborted only when every waiter has.
 * Failures (thrown probes and values `isCacheable` rejects) are never cached.
 */
export function createProbeCache<T>(options: { ttlMs: number }): ProbeCache<T> {
  const entries = new Map<string, CachedProbe<T>>();
  const inFlight = new Map<string, InFlightProbe<T>>();

  async function load(input: ProbeCacheRead<T>, signal: AbortSignal): Promise<T> {
    const identity = await input.identity();
    const cached = entries.get(input.key);
    if (cached && cached.identity === identity && Date.now() < cached.expiresAt) {
      return cached.value;
    }
    entries.delete(input.key);
    const value = await input.probe(signal);
    if (identity !== null && (input.isCacheable?.(value) ?? true)) {
      entries.set(input.key, { identity, value, expiresAt: Date.now() + options.ttlMs });
      if (entries.size > MAX_ENTRIES) entries.delete(entries.keys().next().value!);
    }
    return value;
  }

  function read(input: ProbeCacheRead<T>): Promise<T> {
    let flight = inFlight.get(input.key);
    // A probe every waiter abandoned is ending; a new waiter starts its own.
    if (!flight || flight.controller.signal.aborted) {
      const controller = new AbortController();
      const promise = load(input, controller.signal).finally(() => {
        if (inFlight.get(input.key) === flight) inFlight.delete(input.key);
      });
      flight = { promise, controller, abortableWaiters: 0 };
      inFlight.set(input.key, flight);
    }
    return wait(flight, input.signal);
  }

  return { read };
}

function wait<T>(flight: InFlightProbe<T>, signal: AbortSignal | undefined): Promise<T> {
  if (!signal) {
    flight.abortableWaiters = Infinity;
    return flight.promise;
  }
  flight.abortableWaiters += 1;
  return new Promise<T>((resolve, reject) => {
    function leave(): void {
      flight.abortableWaiters -= 1;
      if (flight.abortableWaiters > 0) {
        reject(signal!.reason);
        return;
      }
      // The last waiter stops the probe and, like an uncached abort, returns once its child ended.
      flight.controller.abort(signal!.reason);
      void flight.promise.catch(() => undefined).finally(() => reject(signal!.reason));
    }
    if (signal.aborted) {
      leave();
      return;
    }
    signal.addEventListener("abort", leave, { once: true });
    flight.promise.then(resolve, reject).finally(() => signal.removeEventListener("abort", leave));
  });
}

/** Changes when the file is replaced, rewritten, re-pointed through a symlink or re-permissioned. */
export async function fileIdentity(filePath: string): Promise<string | null> {
  try {
    const info = await stat(filePath);
    return `${info.dev}:${info.ino}:${info.size}:${info.mtimeMs}:${info.ctimeMs}`;
  } catch {
    return null;
  }
}

/** Changes when an entry is added to, removed from or renamed in any of the directories. */
export async function directoriesIdentity(directories: readonly string[]): Promise<string> {
  const identities = await Promise.all(
    directories.map(async (directory) => {
      try {
        const info = await stat(directory);
        return `${info.dev}:${info.ino}:${info.mtimeMs}`;
      } catch {
        return "missing";
      }
    }),
  );
  return identities.join("|");
}
