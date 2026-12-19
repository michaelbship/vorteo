export async function refreshSetupDirectories(
  connections: ReadonlyMap<string, string>,
  refresh: (serverId: string) => Promise<void>,
  readConnections: () => ReadonlyMap<string, string>,
): Promise<boolean> {
  await Promise.all([...connections.keys()].map(refresh));
  const current = readConnections();
  return (
    current.size === connections.size &&
    [...connections].every(([serverId, token]) => current.get(serverId) === token)
  );
}

interface SetupAuthority {
  serverId?: string;
  hostSnapshotApplied: boolean;
}

export function isSetupAuthorityCurrent(serverId: string, authority: SetupAuthority): boolean {
  return authority.serverId === serverId && authority.hostSnapshotApplied;
}
