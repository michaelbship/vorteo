import { HostRouteBootstrapBoundary } from "@/components/host-route-bootstrap-boundary";
import { QuestionsScreen } from "@/screens/questions-screen";

export default function QuestionsRoute() {
  return (
    <HostRouteBootstrapBoundary>
      <QuestionsScreen />
    </HostRouteBootstrapBoundary>
  );
}
