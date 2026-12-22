export async function refreshSetupDirectories(
  connections: ReadonlyMap<string, string>,
  refresh: (serverId: string) => Promise<void>,
  readConnections: () => ReadonlyMap<string, string>,
): Promise<boolean> {
  const serverIds = [...connections.keys()];
  function sameConnections(): boolean {
    const current = readConnections();
    return (
      current.size === connections.size &&
      [...connections].every(([serverId, token]) => current.get(serverId) === token)
    );
  }

  // A demand refresh can join a request from the previous connection. Wait for
  // that request to settle before asking for the current connection's snapshot.
  await Promise.allSettled(serverIds.map(refresh));
  if (!sameConnections()) return false;
  await Promise.all(serverIds.map(refresh));
  return sameConnections();
}

interface SetupAuthority {
  serverId?: string;
  hostSnapshotApplied: boolean;
}

interface SetupAttempts {
  serverIds: readonly string[];
  /** False when the set-up write was refused locally; the refusal is already logged. */
  setup: (serverId: string) => boolean;
  /**
   * The one place a daemon's failed set-up is reported, once: `error` is undefined for a
   * refused write and the thrown value otherwise.
   */
  onError: (serverId: string, error: unknown) => void;
}

export function runSetupForDaemons({ serverIds, setup, onError }: SetupAttempts): void {
  for (const serverId of serverIds) {
    let done: boolean;
    try {
      done = setup(serverId);
    } catch (error) {
      onError(serverId, error);
      continue;
    }
    if (!done) onError(serverId, undefined);
  }
}

export function isSetupAuthorityCurrent(serverId: string, authority: SetupAuthority): boolean {
  return authority.serverId === serverId && authority.hostSnapshotApplied;
}
