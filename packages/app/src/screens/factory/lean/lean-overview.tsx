import { useCallback, useMemo, useState } from "react";
import { Text, View } from "react-native";
import { useTranslation } from "react-i18next";
import { StyleSheet } from "react-native-unistyles";
import { SettingsCard, SettingsRow, SettingsSection } from "@/components/settings";
import { Button } from "@/components/ui/button";
import type { ProjectFactoryState } from "@/components/sidebar/factory-state";
import { isWeb } from "@/constants/platform";
import { requestInstallationOwner } from "@/execution-installation/client";
import { useOwnerAccess } from "@/execution-installation/owner-access";
import {
  installationHostServerId,
  readExecutionInstallation,
} from "@/execution-installation/policy";
import { collectThreadQuestions } from "@/open-questions/global-model";
import { useSessionStore } from "@/stores/session-store";
import { navigateToAgent } from "@/utils/navigate-to-agent";
import { factoryScopeKey, type FactoryScopeEntry } from "../all-factories-model";
import {
  factoryLeanReprioritize,
  type FactoryLeanStatus,
  type FactoryLeanView,
} from "../../../../../../plugins/factory/shared/lean";
import { ColumnChart, FactoryBoard, Panel, type CardContext } from "../overview-kit";
import { factoryLanes, type FactoryIssue } from "../overview-model";
import { FactoryOwnerAnswerPanel } from "../owner-answer-panel";
import { LeanReleases } from "../releases";
import type { FactoryInvoke } from "../queue";
import { useLeanActivity, useLeanFactoryReads } from "./lean-factory-queries";
import { leanBoardQueue, leanHealthAlerts, leanMachineName, leanRunnerGroups } from "./lean-model";
import { advertisesPrivateFollowUps, LeanPrivateFollowUps } from "./private-follow-ups";

function buildLeanFloorData(
  status: FactoryLeanStatus | null,
  view: FactoryLeanView | null,
  serverId: string,
  repository: string | null,
) {
  const rawIssues = status?.issues ?? view?.inFlight ?? [];
  const machines = view?.machines ?? [];
  const repo = repository ?? "factory/project";
  const baseQueue = {
    fetchedAt: new Date().toISOString(),
    repository: repo,
    error: null,
    issues: [],
  };
  const boardQueue = leanBoardQueue(baseQueue, status, view, repo, serverId);
  const rank = new Map<number, number>(
    (view?.priorityOrder ?? status?.priorityOrder ?? []).map((issueNumber, index) => [
      issueNumber,
      index,
    ]),
  );
  const issues: FactoryIssue[] = [...(boardQueue?.issues ?? [])].sort((left, right) => {
    const leftRank = rank.get(left.number) ?? Number.POSITIVE_INFINITY;
    const rightRank = rank.get(right.number) ?? Number.POSITIVE_INFINITY;
    return leftRank - rightRank;
  });

  const machineBadges = new Map<number, string>();
  const runnerGroups = leanRunnerGroups(status, view, serverId);
  for (const group of runnerGroups) {
    const firstMachine = group.runners.find((runner) => runner.machine)?.machine;
    if (firstMachine) machineBadges.set(group.issue, firstMachine);
  }
  for (const line of rawIssues) {
    if (!machineBadges.has(line.issue) && line.installation) {
      machineBadges.set(line.issue, leanMachineName(line.installation, machines));
    }
  }
  return {
    lanes: factoryLanes(issues),
    hasIssues: issues.length > 0,
    machineBadges,
  };
}

const EMPTY_PENDING_ARCHIVE: ReadonlySet<string> = new Set();

function ProjectQuestionCards({ serverId, projectId }: { serverId: string; projectId: string }) {
  // Questions depend on the host's agents and workspaces only. The session object is replaced
  // on every chat write, which re-collected every project question.
  const agents = useSessionStore((store) => store.sessions[serverId]?.agents);
  const workspaces = useSessionStore((store) => store.sessions[serverId]?.workspaces);
  const projectThreads = useMemo(() => {
    if (!agents || !workspaces) return [];
    const workspaceIds = new Set<string>();
    for (const [workspaceId, workspace] of workspaces.entries()) {
      if (workspace.projectId === projectId) workspaceIds.add(workspaceId);
    }
    if (workspaceIds.size === 0) return [];
    const projectAgents = [...agents.values()].filter(
      (agent) => agent.workspaceId && workspaceIds.has(agent.workspaceId),
    );
    if (projectAgents.length === 0) return [];
    return collectThreadQuestions([
      {
        serverId,
        hostLabel: "",
        agents: projectAgents,
        workspaces,
        pendingArchive: EMPTY_PENDING_ARCHIVE,
      },
    ]);
  }, [projectId, serverId, agents, workspaces]);

  if (projectThreads.length === 0) return null;

  return (
    <SettingsSection title="Open project questions" testID="factory-lean-open-questions" flush>
      <SettingsCard>
        {projectThreads.flatMap((thread) =>
          thread.questions.map((question) => (
            <OpenProjectQuestionRow
              key={`${thread.agentId}:${question.id}`}
              serverId={thread.serverId}
              agentId={thread.agentId}
              threadTitle={thread.threadTitle}
              questionText={question.question}
            />
          )),
        )}
      </SettingsCard>
    </SettingsSection>
  );
}

function OpenProjectQuestionRow({
  serverId,
  agentId,
  threadTitle,
  questionText,
}: {
  serverId: string;
  agentId: string;
  threadTitle: string;
  questionText: string;
}) {
  const handleOpen = useCallback(() => {
    navigateToAgent({ serverId, agentId });
  }, [agentId, serverId]);
  return (
    <SettingsRow label={questionText} hint={threadTitle}>
      <Button variant="secondary" size="sm" onPress={handleOpen}>
        Open
      </Button>
    </SettingsRow>
  );
}

export function LeanFactoryOverview({
  serverId,
  projectId,
  name,
  state,
  invoke,
  active,
}: {
  serverId: string;
  projectId: string;
  name: string | undefined;
  state: ProjectFactoryState;
  invoke: FactoryInvoke;
  active: boolean;
}) {
  const { t } = useTranslation();
  const scope = { serverId, projectId, invoke, enabled: active };
  const { status, view } = useLeanFactoryReads({ ...scope, polling: active });
  const alerts = leanHealthAlerts(status.data ?? null, view.data ?? null);
  const machines = view.data?.machines ?? [];
  const deliveries = view.data?.deliveryQueue ?? [];
  const access = useOwnerAccess();
  const hostId = installationHostServerId(readExecutionInstallation());
  const [reprioritizingIssue, setReprioritizingIssue] = useState<number | null>(null);
  const [reprioritizeError, setReprioritizeError] = useState<string | null>(null);

  const canReprioritize =
    isWeb &&
    hostId === serverId &&
    access.status === "unlocked" &&
    view.data?.readiness?.ownerReprioritize === true;

  const handleOpenAgent = useCallback(
    (agentId: string, targetServerId?: string) => {
      navigateToAgent({ serverId: targetServerId ?? serverId, agentId });
    },
    [serverId],
  );

  const handleMoveToTop = useCallback(
    (issueNumber: number) => {
      setReprioritizingIssue(issueNumber);
      setReprioritizeError(null);
      void requestInstallationOwner("factory/lean", "", {
        method: factoryLeanReprioritize.name,
        input: { projectId, issue: issueNumber, position: "top" },
      })
        .then(() => Promise.all([status.refetch?.(), view.refetch?.()]))
        .catch((error: unknown) => {
          setReprioritizeError(
            error instanceof Error ? error.message : "Could not reprioritize issue.",
          );
        })
        .finally(() => {
          setReprioritizingIssue((current) => (current === issueNumber ? null : current));
        });
    },
    [projectId, status, view],
  );

  const floor = useMemo(
    () => buildLeanFloorData(status.data ?? null, view.data ?? null, serverId, name ?? null),
    [name, serverId, status.data, view.data],
  );

  const boardContext = useMemo<CardContext>(
    () => ({
      openAgent: handleOpenAgent,
      machineBadges: floor.machineBadges,
      onMoveToTop: canReprioritize ? handleMoveToTop : undefined,
      reprioritizingIssue,
    }),
    [canReprioritize, floor.machineBadges, handleMoveToTop, handleOpenAgent, reprioritizingIssue],
  );

  const ownerEntry: FactoryScopeEntry = {
    key: factoryScopeKey(serverId, projectId),
    serverId,
    projectId,
    name: name ?? projectId,
    hostLabel: null,
    state,
    status: state.state,
    drain: state.drain ?? null,
    issues: null,
  };
  return (
    <View style={styles.page} testID="factory-lean-overview">
      <FactoryOwnerAnswerPanel entries={[ownerEntry]} />
      <ProjectQuestionCards serverId={serverId} projectId={projectId} />
      <LeanPrivateFollowUps
        key={factoryScopeKey(serverId, projectId)}
        serverId={serverId}
        projectId={projectId}
        available={advertisesPrivateFollowUps(view.data)}
      />
      {status.error ? (
        <LeanReadError message={status.error.message} retry={status.refetch} />
      ) : null}
      {view.error ? <LeanReadError message={view.error.message} retry={view.refetch} /> : null}
      {reprioritizeError ? (
        <Text style={styles.error} accessibilityRole="alert">
          {reprioritizeError}
        </Text>
      ) : null}
      {floor.hasIssues ? (
        <SettingsSection
          title={t("projectFactory.board.title")}
          testID="factory-lean-floor-board"
          flush
        >
          <FactoryBoard lanes={floor.lanes} context={boardContext} />
        </SettingsSection>
      ) : null}
      <BetaChart view={view.data} />
      <LeanReleases serverId={serverId} projectId={projectId} invoke={invoke} />
      <LeanDeliveriesPanel deliveries={deliveries} />
      <LeanHealthPanel alerts={alerts} machines={machines} />
      <LeanActivityPanel {...scope} />
    </View>
  );
}

function LeanDeliveriesPanel({
  deliveries,
}: {
  deliveries: NonNullable<FactoryLeanView["deliveryQueue"]>;
}) {
  const { t } = useTranslation();
  if (!deliveries.length) return null;
  return (
    <Panel title={t("projectFactory.lean.deliveries")}>
      <SettingsCard>
        {deliveries.map((run) => (
          <SettingsRow
            key={run.jobId}
            label={t(`projectFactory.lean.deliveryKinds.${run.kind}`, {
              defaultValue: run.kind,
            })}
            hint={[
              run.version,
              run.waitingOn ??
                t(`projectFactory.lean.deliveryStates.${run.state}`, {
                  defaultValue: run.state,
                }),
            ]
              .filter(Boolean)
              .join(" · ")}
          />
        ))}
      </SettingsCard>
    </Panel>
  );
}

function LeanHealthPanel({
  alerts,
  machines,
}: {
  alerts: readonly string[];
  machines: FactoryLeanView["machines"];
}) {
  const { t } = useTranslation();
  if (!alerts.length && !machines.length) return null;
  return (
    <Panel title={t("projectFactory.lean.health")}>
      <SettingsCard>
        {alerts.map((alert) => (
          <SettingsRow key={alert} label={alert} />
        ))}
        {machines.map((machine) => (
          <SettingsRow
            key={machine.installation}
            label={leanMachineName(machine.installation, machines)}
            hint={t("projectFactory.lean.machine", {
              freshness: t(`projectFactory.lean.freshness.${machine.freshness}`, {
                defaultValue: machine.freshness,
              }),
              open: machine.runnersOpen,
              max: machine.runnersMax,
            })}
          />
        ))}
      </SettingsCard>
    </Panel>
  );
}

function BetaChart({ view }: { view?: FactoryLeanView | null }) {
  const { t } = useTranslation();
  const recentBetas = view?.betas?.slice(0, 8).toReversed() ?? [];
  if (!recentBetas.length) return null;
  return (
    <Panel title={t("projectFactory.lean.prsPerBeta")}>
      <ColumnChart
        values={recentBetas.map((beta) => new Set(beta.contents.map((item) => item.pr)).size)}
        labels={recentBetas.map((beta) => beta.version)}
        accessibilityLabel={t("projectFactory.lean.prsPerBeta")}
      />
    </Panel>
  );
}

function LeanActivityPanel(scope: Parameters<typeof useLeanActivity>[0]) {
  const { t } = useTranslation();
  const activity = useLeanActivity(scope);
  if (activity.error) {
    return <LeanReadError message={activity.error.message} retry={activity.refetch} />;
  }
  if (!activity.data?.entries.length) return null;
  return (
    <Panel title={t("projectFactory.lean.activity")}>
      <SettingsCard>
        {activity.data.entries.map((entry) => (
          <SettingsRow key={entry.id} label={entry.text} />
        ))}
      </SettingsCard>
    </Panel>
  );
}

export function LeanReadError({ message, retry }: { message: string; retry: () => void }) {
  const { t } = useTranslation();
  const handleRetry = useCallback(() => retry(), [retry]);
  return (
    <View style={styles.errorBlock}>
      <Text style={styles.error} accessibilityRole="alert">
        {message}
      </Text>
      <Button variant="outline" size="sm" onPress={handleRetry}>
        {t("common.actions.retry")}
      </Button>
    </View>
  );
}

const styles = StyleSheet.create((theme) => ({
  page: { gap: theme.spacing[6] },
  errorBlock: { alignItems: "flex-start", gap: theme.spacing[2] },
  error: { color: theme.colors.statusDanger, fontSize: theme.fontSize.base },
}));
