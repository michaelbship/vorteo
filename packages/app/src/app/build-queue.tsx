import { HostRouteBootstrapBoundary } from "@/components/host-route-bootstrap-boundary";
import { BuildQueueScreen } from "@/screens/build-queue-screen";

export default function BuildQueueRoute() {
  return (
    <HostRouteBootstrapBoundary>
      <BuildQueueScreen />
    </HostRouteBootstrapBoundary>
  );
}
