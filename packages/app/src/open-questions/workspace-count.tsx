import { MessageCircleQuestion } from "lucide-react-native";
import { Text, View } from "react-native";
import { StyleSheet, withUnistyles } from "react-native-unistyles";
import {
  selectPendingArchiveAgentIds,
  useArchiveAgentPendingQuery,
  usePendingArchiveAgentIds,
} from "@/hooks/use-archive-agent";
import { Tooltip, TooltipContent, TooltipText, TooltipTrigger } from "@/components/ui/tooltip";
import { useSessionStore } from "@/stores/session-store";
import type { Theme } from "@/styles/theme";
import { workspaceOpenQuestionCount, workspacesOpenQuestionCount } from "./model";
import { MarkHint } from "@/components/ui/mark-hint";
import { openQuestionsExplanation } from "@/components/sidebar/explanations";

const QuestionIcon = withUnistyles(MessageCircleQuestion);
const iconColor = (theme: Theme) => ({ color: theme.colors.statusWarning });

export function useWorkspaceOpenQuestionCount(serverId: string, workspaceId: string): number {
  const pending = usePendingArchiveAgentIds(serverId);
  return useSessionStore((state) => {
    const session = state.sessions[serverId];
    if (!session?.serverInfo?.features?.agentQuestions) return 0;
    return workspaceOpenQuestionCount(session.agents.values(), workspaceId, pending);
  });
}

/** A warm, static marker: it stays until the owner answers, so it never pulses. */
export function WorkspaceOpenQuestionCount({
  serverId,
  workspaceId,
}: {
  serverId: string;
  workspaceId: string;
}) {
  const count = useWorkspaceOpenQuestionCount(serverId, workspaceId);
  if (!count) return null;
  return (
    <MarkHint asChild {...openQuestionsExplanation(count)}>
      <View>
        <OpenQuestionBadge
          count={count}
          testID={`workspace-open-questions-${serverId}-${workspaceId}`}
        />
      </View>
    </MarkHint>
  );
}

function OpenQuestionBadge({ count, testID }: { count: number; testID: string }) {
  return (
    <View style={styles.badge} testID={testID}>
      <QuestionIcon size={12} uniProps={iconColor} />
      <Text
        style={styles.text}
        accessibilityLabel={`${count} open ${count === 1 ? "question" : "questions"} for you`}
      >
        {count}
      </Text>
    </View>
  );
}

export interface ProjectQuestionWorkspace {
  serverId: string;
  workspaceId: string;
}

/** Open questions across a folded project's workspaces, which may sit on several hosts. */
function useProjectOpenQuestionCount(workspaces: readonly ProjectQuestionWorkspace[]): number {
  const pendingState = useArchiveAgentPendingQuery().data;
  return useSessionStore((state) => {
    const idsByServer = new Map<string, Set<string>>();
    for (const { serverId, workspaceId } of workspaces) {
      const ids = idsByServer.get(serverId) ?? new Set<string>();
      ids.add(workspaceId);
      idsByServer.set(serverId, ids);
    }
    let total = 0;
    for (const [serverId, ids] of idsByServer) {
      const session = state.sessions[serverId];
      if (!session?.serverInfo?.features?.agentQuestions) continue;
      const pending = selectPendingArchiveAgentIds(pendingState ?? {}, serverId);
      total += workspacesOpenQuestionCount(session.agents.values(), ids, pending);
    }
    return total;
  });
}

/**
 * A folded project hides its workspace rows, so it carries their question badges added up. The
 * project row has no hover card, so the badge explains itself.
 */
export function ProjectOpenQuestionCount({
  projectViewKey,
  workspaces,
}: {
  projectViewKey: string;
  workspaces: readonly ProjectQuestionWorkspace[];
}) {
  const count = useProjectOpenQuestionCount(workspaces);
  if (!count) return null;
  const label = `${count} open ${count === 1 ? "question" : "questions"} in this project`;
  return (
    <Tooltip enabledOnMobile={false}>
      <TooltipTrigger asChild>
        <View>
          <OpenQuestionBadge count={count} testID={`project-open-questions-${projectViewKey}`} />
        </View>
      </TooltipTrigger>
      <TooltipContent>
        <TooltipText label={label} description="Answer them in the Open questions card." />
      </TooltipContent>
    </Tooltip>
  );
}

const styles = StyleSheet.create((theme) => ({
  badge: {
    flexDirection: "row",
    alignItems: "center",
    gap: 2,
    flexShrink: 0,
    paddingHorizontal: theme.spacing[1],
    paddingVertical: theme.spacing[0.5],
    borderRadius: theme.borderRadius.md,
    backgroundColor: theme.colors.statusWarningTint,
  },
  text: { color: theme.colors.statusWarning, fontSize: theme.fontSize.sm },
}));
