export function buildPluginSettingsRoute(serverId: string, pluginId: string, screenId: string) {
  return {
    pathname: "/settings/hosts/[serverId]/plugins/[pluginId]/[screenId]" as const,
    params: { serverId, pluginId, screenId },
  };
}

// The client catalog exposes plugin IDs but no provider registrations. Bundled
// provider plugins use the provider ID followed by "-provider".
export function pluginProviderId(pluginId: string): string | null {
  return /^(.+)-provider$/.exec(pluginId)?.[1] ?? null;
}
