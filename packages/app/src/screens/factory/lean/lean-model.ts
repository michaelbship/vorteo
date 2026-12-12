import type { FactoryChip } from "@/components/sidebar/factory-card-roles";
import type { FactoryQueueIssue } from "@/components/sidebar/factory-card-model";
import type {
  FactoryLeanStatus,
  FactoryLeanView,
} from "../../../../../../plugins/factory/shared/lean";

import type { FactoryQueue } from "../queue";

type IssueLine = FactoryLeanStatus["issues"][number];

const LEAN_TILE_ROLES = [
  ["factory-intake", "sidebar.factoryCard.leanTiles.lead"],
  ["factory-mechanic", "sidebar.factoryCard.leanTiles.mechanic"],
] as const;

export function leanTiles(
  chips: readonly FactoryChip[],
  t: (key: string) => string,
): FactoryChip[] {
  return LEAN_TILE_ROLES.map(([key, labelKey]) => {
    const chip = chips.find((item) => item.key === key);
    return Object.assign({ entry: null, status: undefined }, chip, {
      key,
      label: t(labelKey),
      isRole: true,
    });
  });
}

const QUEUE_STAGES: Readonly<Record<string, NonNullable<FactoryQueueIssue["stage"]>>> = {
  claimed: "planning",
  planning: "planning",
  "plan-ready": "planning",
  building: "building",
  checks: "building",
  review: "review",
  repair: "repair",
  accepting: "review",
  "sent-back": "repair",
  approved: "merging",
  merged: "merging",
  parked: "blocked",
  blocked: "blocked",
};

export function leanStageBarIssues(lines: readonly IssueLine[]): FactoryQueueIssue[] {
  return lines
    .filter((line) => line.stage !== "merged")
    .map((line) => ({
      number: line.issue,
      title: line.title,
      stage: QUEUE_STAGES[line.stage] ?? "queued",
      label: "running",
      url: "",
      pr: null,
      agents: [],
    }));
}

type BoardIssue = FactoryQueue["issues"][number];

function boardAgents(
  runners: LeanRunner[] | undefined,
  previous: BoardIssue["agents"],
): BoardIssue["agents"] {
  if (!runners) return previous;
  return runners.map((runner) => ({
    agentId: runner.agentId,
    serverId: runner.serverId,
    role: runner.role === "builder" ? "worker" : "reviewer",
    status: previous.find((agent) => agent.agentId === runner.agentId)?.status ?? "unknown",
  }));
}

function boardPull(
  pr: IssueLine["pr"],
  previous: BoardIssue["pr"],
  repository: string,
): BoardIssue["pr"] {
  if (!pr) return previous;
  const checks = pr.checks;
  return {
    number: pr.number,
    headSha: pr.headSha,
    url: `https://github.com/${repository}/pull/${pr.number}`,
    checks: checks === "passing" || checks === "failing" || checks === "pending" ? checks : null,
    reviewDecision: previous?.headSha === pr.headSha ? previous.reviewDecision : null,
  };
}

function boardStage(line: IssueLine, old?: BoardIssue) {
  const stage = QUEUE_STAGES[line.stage] ?? old?.stage ?? "queued";
  let label: BoardIssue["label"] = "running";
  if (stage === "blocked") label = "blocked";
  if (stage === "queued") label = old?.label ?? "ready";
  return { stage, label };
}

/** The GitHub queue includes unclaimed issues. The Lean ledger owns runner placement and stage. */
export function leanBoardQueue(
  queue: FactoryQueue | null,
  status: FactoryLeanStatus | null,
  view: FactoryLeanView | null,
  repository: string | null,
  serverId: string,
): FactoryQueue | null {
  if (!queue || !repository) return queue;
  const lines = status?.issues ?? view?.inFlight;
  if (!lines) return queue;
  const issues = new Map(queue.issues.map((issue) => [issue.number, issue]));
  const groups = new Map(
    leanRunnerGroups(status, view, serverId).map((group) => [group.issue, group.runners]),
  );
  for (const line of lines) {
    if (line.stage === "merged") {
      issues.delete(line.issue);
      continue;
    }
    const old = issues.get(line.issue);
    const { stage, label } = boardStage(line, old);
    const agents = boardAgents(groups.get(line.issue), old?.agents ?? []);
    issues.set(line.issue, {
      number: line.issue,
      title: line.title,
      url: old?.url ?? `https://github.com/${repository}/issues/${line.issue}`,
      stage,
      label,
      claim: old?.claim,
      pr: boardPull(line.pr, old?.pr ?? null, repository),
      agents,
    });
  }
  return { ...queue, issues: [...issues.values()] };
}

export function leanMachineName(installation: string, machines: FactoryLeanView["machines"]) {
  return (
    machines.find((machine) => machine.installation === installation)?.friendlyName ||
    installation.split("/")[0] ||
    installation
  );
}

export interface LeanRunner {
  agentId: string;
  serverId: string | null;
  role: "builder" | "reviewer";
  machine: string | null;
}

export function leanRunnerGroups(
  status: FactoryLeanStatus | null,
  view: FactoryLeanView | null,
  serverId: string,
) {
  const machines = view?.machines ?? [];
  return (status?.issues ?? view?.inFlight ?? []).flatMap((line) => {
    const runners = (line.runners ?? (line.runner ? [line.runner] : [])).flatMap(
      (runner): LeanRunner[] => {
        if (runner.role !== "lead" && runner.role !== "reviewer") return [];
        const installation =
          runner.installation ?? (runner.role === "lead" ? line.installation : null);
        const machine = machines.find((item) => item.installation === installation);
        const local =
          !installation ||
          (status ? installation === status.installation : installation.startsWith(serverId + "/"));
        return [
          {
            agentId: runner.agentId,
            role: runner.role === "lead" ? "builder" : "reviewer",
            serverId: runner.serverId ?? (local ? serverId : (machine?.serverId ?? null)),
            machine:
              runner.friendlyName ||
              (installation ? leanMachineName(installation, machines) : null),
          },
        ];
      },
    );
    return runners.length ? [{ issue: line.issue, title: line.title, runners }] : [];
  });
}

export type LeanRunnerGroup = ReturnType<typeof leanRunnerGroups>[number];

export function leanHealthAlerts(status: FactoryLeanStatus | null, view: FactoryLeanView | null) {
  return [
    ...new Set([
      ...(status?.alerts ?? []),
      ...(view?.health.alerts ?? []),
      ...(!view?.recipe.valid && view?.recipe.error ? [view.recipe.error] : []),
    ]),
  ];
}
