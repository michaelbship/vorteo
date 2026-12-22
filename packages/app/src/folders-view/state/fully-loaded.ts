interface DirectoryHydration {
  hasHydratedAgents: boolean;
  hasHydratedWorkspaces: boolean;
}

export function isDaemonFullyLoaded(session: DirectoryHydration | undefined): boolean {
  return session?.hasHydratedAgents === true && session.hasHydratedWorkspaces;
}
