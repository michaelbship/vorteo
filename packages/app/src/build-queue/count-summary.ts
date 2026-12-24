import type { CardHeaderSummary, CardTriagePill } from "@/agent-stream/card-triage-strip";
import type { BuildQueueView } from "./model";

/** Running and waiting jobs as the status pills of the thread card and the sidebar row. */
export function buildQueueCountSummary(
  { runningCount, waitingCount }: Pick<BuildQueueView, "runningCount" | "waitingCount">,
  accessibilityLabel: string,
  testIDPrefix: string,
): CardHeaderSummary {
  const pills: CardTriagePill[] = [];
  if (runningCount > 0) {
    pills.push({
      tone: "running",
      mark: "running",
      label: String(runningCount),
      accessibilityLabel: `${runningCount} running`,
      testID: `${testIDPrefix}-running-count`,
    });
  }
  if (waitingCount > 0) {
    pills.push({
      tone: "waiting",
      mark: "waiting",
      label: String(waitingCount),
      accessibilityLabel: `${waitingCount} waiting`,
      testID: `${testIDPrefix}-waiting-count`,
    });
  }
  return { pills, accessibilityLabel };
}
