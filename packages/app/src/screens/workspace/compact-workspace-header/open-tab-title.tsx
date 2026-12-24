import { View } from "react-native";
import { useTranslation } from "react-i18next";
import { StyleSheet } from "react-native-unistyles";
import { useShallow } from "zustand/shallow";
import { isTabTurnActive, resolveAgentLabel } from "@/agent-presentation";
import { StatusMark } from "@/components/status-mark";
import { FadingSingleLineText } from "@/components/ui/fading-single-line-text";
import {
  WorkspaceTabPresentationResolver,
  type WorkspaceTabPresentation,
} from "@/screens/workspace/workspace-tab-presentation";
import type { WorkspaceTabDescriptor } from "@/screens/workspace/workspace-tabs-types";
import { useSessionStore } from "@/stores/session-store";
import { cornerStateMark, type SidebarStatusKeyState } from "@/utils/sidebar-agent-state";
import { threadStatusState } from "@/utils/workspace-agent-activity";

interface OpenTabTitleProps {
  tab: WorkspaceTabDescriptor;
  serverId: string;
  workspaceId: string;
}

/** What is open on a phone: the thread's title with its state, or the draft's, file's or tool's. */
export function OpenTabTitle({ tab, serverId, workspaceId }: OpenTabTitleProps) {
  if (tab.target.kind === "agent") {
    return (
      <ThreadTitle
        serverId={tab.target.environment?.serverId ?? serverId}
        agentId={tab.target.agentId}
      />
    );
  }
  return (
    <WorkspaceTabPresentationResolver tab={tab} serverId={serverId} workspaceId={workspaceId}>
      {renderPresentation}
    </WorkspaceTabPresentationResolver>
  );
}

function renderPresentation({ label, statusBucket }: WorkspaceTabPresentation) {
  return <TitleLine title={label} state={statusBucket} />;
}

/** The thread's title with the state its sidebar line has. A message just sent counts as well. */
function ThreadTitle({ serverId, agentId }: { serverId: string; agentId: string }) {
  const { t } = useTranslation();
  const { title, state } = useSessionStore(
    useShallow((store) => {
      const session = store.sessions[serverId];
      const agent = session?.agents.get(agentId) ?? session?.agentDetails.get(agentId);
      return {
        title: agent?.title ?? null,
        state:
          session && agent
            ? threadStatusState(session.agents, agent, isTabTurnActive(session, agent, agentId))
            : null,
      };
    }),
  );
  return (
    <TitleLine title={resolveAgentLabel(title) ?? t("sidebar.threads.untitled")} state={state} />
  );
}

function TitleLine({ title, state }: { title: string; state: SidebarStatusKeyState | null }) {
  return (
    <View style={styles.line}>
      {state && cornerStateMark(state) ? <StatusMark state={state} /> : null}
      <FadingSingleLineText
        containerStyle={styles.clip}
        style={styles.title}
        testID="workspace-header-open-tab"
      >
        {title}
      </FadingSingleLineText>
    </View>
  );
}

const styles = StyleSheet.create((theme) => ({
  line: {
    flexDirection: "row",
    alignItems: "center",
    gap: theme.spacing[1.5],
    minWidth: 0,
  },
  clip: {
    flexShrink: 1,
  },
  title: {
    fontSize: theme.fontSize.base,
    fontWeight: theme.fontWeight.medium,
    color: theme.colors.foreground,
  },
}));
