import { useLocalSearchParams, useRouter } from "expo-router";
import { useCallback, useMemo } from "react";
import { HostRouteBootstrapBoundary } from "@/components/host-route-bootstrap-boundary";
import { parseProfileRoute } from "@/agent-profiles/settings/agent-profile-page-model";
import { useSharedProviderProfiles } from "@/agent-profiles/settings/use-shared-provider-profiles";
import {
  SharedProfileDialog,
  ProfileStatusDialog,
} from "@/agent-profiles/settings/shared-profile-dialog";
import SettingsScreen from "@/screens/settings-screen";
import type { SettingsView } from "@/navigation/settings-navigation";

function ProfileRouteBody() {
  const { serverId, providerType, profileId } = parseProfileRoute(useLocalSearchParams());
  const {
    shared,
    ready,
    error,
    providerType: family,
  } = useSharedProviderProfiles(serverId ?? "", providerType ?? "");
  const router = useRouter();
  const view = useMemo<SettingsView>(
    () => ({
      kind: "section",
      section: "providers",
      focus: family ? { kind: "provider", providerType: family } : undefined,
    }),
    [family],
  );
  const close = useCallback(() => {
    if (family && serverId)
      router.replace({
        pathname: "/settings/accounts/[providerType]",
        params: { providerType: family, serverId },
      });
    else router.replace("/settings/providers");
  }, [router, family, serverId]);
  let message = error instanceof Error ? error.message : "Loading profiles…";
  if (!serverId || !providerType || !profileId) message = "Profile address is incomplete";
  return (
    <>
      <SettingsScreen view={view} preserveAddress />
      {serverId && providerType && profileId && shared && ready ? (
        <SharedProfileDialog
          key={JSON.stringify([serverId, providerType, profileId])}
          serverId={serverId}
          provider={providerType}
          profileId={profileId}
          shared={shared}
          onClose={close}
        />
      ) : (
        <ProfileStatusDialog onClose={close} message={message} />
      )}
    </>
  );
}
export default function ProfileRoute() {
  return (
    <HostRouteBootstrapBoundary>
      <ProfileRouteBody />
    </HostRouteBootstrapBoundary>
  );
}
