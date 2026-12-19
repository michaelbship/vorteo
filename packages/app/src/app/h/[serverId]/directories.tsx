import { HostRouteBootstrapBoundary } from "@/components/host-route-bootstrap-boundary";
import { DirectoriesScreen } from "@/folders-view/directories/directories-screen";
import { useHostRouteServerId } from "@/navigation/host-route-context";
import { StartupSplashScreen } from "@/screens/startup-splash-screen";

export default function HostDirectoriesRoute() {
  const serverId = useHostRouteServerId();
  return (
    <HostRouteBootstrapBoundary>
      {serverId ? <DirectoriesScreen serverId={serverId} /> : <StartupSplashScreen />}
    </HostRouteBootstrapBoundary>
  );
}
