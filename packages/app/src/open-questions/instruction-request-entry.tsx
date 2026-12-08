import { useCallback, useMemo, useSyncExternalStore } from "react";
import { Text, View } from "react-native";
import { useRouter } from "expo-router";
import { StyleSheet } from "react-native-unistyles";
import type { InstructionRequestQuery } from "@getpaseo/protocol/instruction-requests";
import { taskCardStyles } from "@/agent-stream/task-card-styles";
import { Button } from "@/components/ui/button";
import { waitingInstructionRequests } from "@/execution-installation/failure-review";
import { healthCardAnchorId, revealHealthCard } from "@/execution-installation/health-cards";
import {
  reviewInstructionRequest,
  type InstructionEffect,
} from "@/execution-installation/instruction-diff";
import { useInstallationSystemModel } from "@/execution-installation/panel";
import { requestSettingsJump, SYSTEM_HEALTH_ROUTE } from "@/screens/settings/settings-jump";
import { useVortonTouch } from "@/vorton-touch";

type InstructionRequest = InstructionRequestQuery["requests"][number];

export interface WaitingInstructionRequests {
  requests: InstructionRequest[];
  /** The instructions in effect, so a single request can be named by what it would do. */
  current: string;
}

const noSubscription = () => () => {};
const noState = () => null;

/**
 * Agent instruction changes waiting on the owner, read from the installation's shared polling
 * state. Null while controls are locked or nothing waits.
 */
export function useWaitingInstructionRequests(): WaitingInstructionRequests | null {
  const model = useInstallationSystemModel();
  const getState = model ? model.getState : noState;
  const state = useSyncExternalStore(model ? model.subscribe : noSubscription, getState, getState);
  const overview = state?.unlocked ? state.instructionRequests : null;
  return useMemo(() => {
    const requests = waitingInstructionRequests(overview);
    if (!overview || requests.length === 0) return null;
    return { requests, current: overview.appendSystemPrompt ?? "" };
  }, [overview]);
}

const QUESTION: Record<InstructionEffect, string> = {
  add: "Add instructions for all agents?",
  change: "Change the instructions for all agents?",
  remove: "Remove the instructions for all agents?",
  none: "Apply an instruction change that changes nothing?",
  stale: "Change the instructions for all agents?",
};

/** Where a request came from, from the submitting credential and never from agent text. */
function sourceLine(requests: readonly InstructionRequest[]): string {
  const fromDev = requests.some((request) => request.environment !== "host");
  const fromHost = requests.some((request) => request.environment === "host");
  if (requests.length === 1)
    return fromDev
      ? "Agent instruction change · from Dev, not trusted"
      : "Agent instruction change · from a Host agent";
  if (fromDev && fromHost) return "From Host and Dev agents; Dev is not trusted";
  return fromDev ? "From Dev agents, not trusted" : "From Host agents";
}

/**
 * A pointer in Open questions to agent instruction changes waiting on the owner. It shows only
 * what Vorteo itself knows, never the agent's text, and its one action opens the full review in
 * Settings, where the owner applies or rejects the exact text.
 */
export function InstructionRequestEntry({
  requests,
  current,
  onBeforeNavigate,
}: WaitingInstructionRequests & { onBeforeNavigate?: () => void }) {
  const controlSize = useVortonTouch() ? "md" : "sm";
  const router = useRouter();
  const review = useCallback(() => {
    onBeforeNavigate?.();
    revealHealthCard("instructions", "host");
    if (
      !requestSettingsJump({
        pane: "system.overview",
        anchorId: healthCardAnchorId("host", "instructions"),
        focus: true,
      })
    )
      router.push(SYSTEM_HEALTH_ROUTE);
  }, [onBeforeNavigate, router]);
  const title =
    requests.length === 1
      ? QUESTION[reviewInstructionRequest(requests[0], current, false).effect]
      : `${requests.length} agent instruction changes are waiting`;
  return (
    <View style={[styles.item, taskCardStyles.proseInset]} testID="global-instruction-request">
      <Text style={styles.title}>{title}</Text>
      <Text style={styles.meta}>{sourceLine(requests)}</Text>
      <Text style={styles.muted}>
        Nothing changes until you read the full text and decide in Settings.
      </Text>
      <View style={styles.actions}>
        <Button size={controlSize} variant="outline" onPress={review}>
          Review
        </Button>
      </View>
    </View>
  );
}

const styles = StyleSheet.create((theme) => ({
  item: { gap: theme.spacing[1.5], paddingVertical: theme.spacing[2] },
  title: {
    color: theme.colors.foreground,
    fontSize: theme.fontSize.sm,
    fontWeight: theme.fontWeight.medium,
  },
  meta: { color: theme.colors.foregroundExtraMuted, fontSize: theme.fontSize.sm },
  muted: { color: theme.colors.foregroundMuted, fontSize: theme.fontSize.sm },
  actions: { flexDirection: "row", justifyContent: "flex-end", paddingTop: theme.spacing[1] },
}));
