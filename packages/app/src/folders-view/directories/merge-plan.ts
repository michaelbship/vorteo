import type { DirectoryNode } from "./by-directory";

export type MergeRefusal = "worktree" | "single-record";

export interface MergeMove {
  agentId: string;
  from: string;
  to: string;
  /** The moving thread that started this one; it is not moved when that one is not. */
  startedBy?: string;
}

export type MergePlan =
  | { kind: "refused"; reason: MergeRefusal }
  | { kind: "plan"; keep: string; moves: MergeMove[]; emptied: string[] };

interface MergeAgent {
  id: string;
  workspaceId: string | undefined;
  parentAgentId: string | null;
  archivedAt?: Date | null;
}

function countMovingParents(agentId: string, movingParents: ReadonlyMap<string, string>): number {
  const seen = new Set([agentId]);
  let parentId = movingParents.get(agentId);
  while (parentId !== undefined && !seen.has(parentId)) {
    seen.add(parentId);
    parentId = movingParents.get(parentId);
  }
  return seen.size - 1;
}

interface PlanMergeInput {
  node: Pick<DirectoryNode, "kind" | "recordIds">;
  agents: readonly MergeAgent[];
}

export function planMerge(input: PlanMergeInput): MergePlan {
  const { node, agents } = input;
  if (node.kind === "worktree") return { kind: "refused", reason: "worktree" };
  if (node.recordIds.length < 2) return { kind: "refused", reason: "single-record" };

  const [keep, ...emptied] = node.recordIds;
  const sourceRecords = new Set(emptied);
  const moves: MergeMove[] = [];
  const parents = new Map<string, string>();
  for (const agent of agents) {
    if (agent.archivedAt || agent.workspaceId === undefined) continue;
    if (!sourceRecords.has(agent.workspaceId)) continue;
    moves.push({ agentId: agent.id, from: agent.workspaceId, to: keep });
    if (agent.parentAgentId !== null) parents.set(agent.id, agent.parentAgentId);
  }
  const movingIds = new Set(moves.map((move) => move.agentId));
  const movingParents = new Map([...parents].filter(([, parentId]) => movingIds.has(parentId)));
  const byDepth = moves.map((move) => ({
    move,
    depth: countMovingParents(move.agentId, movingParents),
  }));
  byDepth.sort((left, right) => left.depth - right.depth);
  const ordered: MergeMove[] = [];
  for (const { move } of byDepth) {
    const startedBy = movingParents.get(move.agentId);
    ordered.push(
      startedBy === undefined
        ? move
        : { agentId: move.agentId, from: move.from, to: move.to, startedBy },
    );
  }
  return { kind: "plan", keep, moves: ordered, emptied };
}

type PlannedMerge = Extract<MergePlan, { kind: "plan" }>;

export function samePlan(left: PlannedMerge, right: PlannedMerge): boolean {
  if (left.keep !== right.keep || left.emptied.length !== right.emptied.length) return false;
  if (!left.emptied.every((id, index) => id === right.emptied[index])) return false;
  if (left.moves.length !== right.moves.length) return false;
  return left.moves.every((move, index) => {
    const other = right.moves[index];
    return (
      move.agentId === other.agentId &&
      move.from === other.from &&
      move.to === other.to &&
      move.startedBy === other.startedBy
    );
  });
}

/** COMPAT(agentMove): only a Host that advertises it moves threads between records. */
export function hostMovesThreads(features: { agentMove?: boolean } | null | undefined): boolean {
  return features?.agentMove === true;
}

interface ArchiveRecord {
  id: string;
  archivingAt: string | null;
  protected?: boolean;
  standing?: boolean;
  setupStatus?: string | null;
  scripts: readonly { lifecycle: string }[];
}

// Busy or held records are never offered as empty. Open terminals cannot be seen from here;
// the confirmation says they close.
function isIdleUnheldRecord(record: ArchiveRecord): boolean {
  if (record.protected === true || record.standing === true) return false;
  if (record.setupStatus === "running") return false;
  return !record.scripts.some((script) => script.lifecycle === "running");
}

interface ArchiveEmptyRecordInput {
  node: Pick<DirectoryNode, "kind" | "recordIds"> | undefined;
  record: ArchiveRecord | undefined;
  hasUnarchivedThread: boolean;
}

export function mayArchiveEmptyRecord(input: ArchiveEmptyRecordInput): boolean {
  const { node, record, hasUnarchivedThread } = input;
  if (!node || !record || node.kind === "worktree") return false;
  if (record.archivingAt || hasUnarchivedThread || !isIdleUnheldRecord(record)) return false;
  return node.recordIds.indexOf(record.id) > 0;
}

export type ArchiveOutcome =
  | { kind: "archived" }
  | { kind: "changed" }
  | { kind: "failed"; error: string };

/** A Host refusal because a thread arrived reads as "this directory changed". */
export function archiveOutcome(result: {
  error: string | null;
  errorCode?: string | null;
}): ArchiveOutcome {
  if (result.errorCode === "record_not_empty") return { kind: "changed" };
  if (result.error !== null) return { kind: "failed", error: result.error };
  return { kind: "archived" };
}
