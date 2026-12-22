import { HostRouteBootstrapBoundary } from "@/components/host-route-bootstrap-boundary";
import { DirectoriesScreen } from "@/folders-view/directories/directories-screen";
import { useHostRouteServerId } from "@/navigation/host-route-context";
import { StartupSplashScreen } from "@/screens/startup-splash-screen";

export default function HostDirectoriesRoute() {
  const serverId = useHostRouteServerId();
  return (
    <HostRouteBootstrapBoundary>
      {/* Keyed so a switch to another Host starts with fresh feedback and no action in flight. */}
      {serverId ? (
        <DirectoriesScreen key={serverId} serverId={serverId} />
      ) : (
        <StartupSplashScreen />
      )}
    </HostRouteBootstrapBoundary>
  );
}
