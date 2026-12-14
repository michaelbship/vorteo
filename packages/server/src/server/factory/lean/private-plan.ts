import { createHash } from "node:crypto";
import type { ClaimState } from "../project/state.js";
import type { BuilderPublishReceipt } from "./builder-git.js";
import type { readBuilderPlanReply } from "./builder-runtime.js";
import type { AdmissionFacts, LeanLedger } from "./types.js";

export type BuilderProposal = NonNullable<ReturnType<typeof readBuilderPlanReply>>;
type Plan = NonNullable<AdmissionFacts["plan"]>;

export interface PlanScope {
  projectId: string;
  repository: string;
  installation: string;
  issue: number;
  branch: string;
}

export interface PrivatePlan extends PlanScope {
  agentId: string;
  attemptId: string;
  head: string;
  proposal: BuilderProposal;
  record: Plan & { revision: string };
}

export interface PlanLedger extends LeanLedger {
  runtimeClaims?: Record<string, ClaimState>;
  privatePlans?: Record<string, PrivatePlan>;
  builderPublications?: Record<string, BuilderPublishReceipt>;
}

export interface PlanClaimIdentity {
  attemptId: string;
  head: string;
}

export function holdsPlanClaim(
  data: PlanLedger,
  saved: PrivatePlan,
  machineClaim?: PlanClaimIdentity | null,
): boolean {
  if (machineClaim !== undefined)
    return machineClaim?.attemptId === saved.attemptId && machineClaim.head === saved.head;
  const claim = data.runtimeClaims?.[saved.issue];
  return (
    claim?.status === "held" &&
    claim.branch === saved.branch &&
    claim.attemptId === saved.attemptId &&
    claim.baseSha === saved.head
  );
}

export function makePrivatePlan(
  scope: PlanScope,
  agentId: string,
  attemptId: string,
  head: string,
  proposal: BuilderProposal,
  at: string,
): PrivatePlan {
  const revision = createHash("sha256")
    .update(
      JSON.stringify([
        scope.projectId,
        scope.repository,
        scope.installation,
        scope.issue,
        scope.branch,
        agentId,
        attemptId,
        head,
        proposal,
        at,
      ]),
    )
    .digest("hex");
  return {
    ...scope,
    agentId,
    attemptId,
    head,
    proposal,
    record: { revision, postedAt: at, files: [...new Set(proposal.files)], heavy: proposal.heavy },
  };
}

export function boundPrivatePlan(
  data: PlanLedger,
  scope: PlanScope,
  head: string,
  machineClaim?: PlanClaimIdentity | null,
): PrivatePlan | null {
  const saved = data.privatePlans?.[scope.issue];
  if (
    !saved ||
    saved.issue !== scope.issue ||
    saved.proposal.issue !== scope.issue ||
    saved.projectId !== scope.projectId ||
    saved.repository !== scope.repository ||
    saved.installation !== scope.installation ||
    saved.branch !== scope.branch ||
    !holdsPlanClaim(data, saved, machineClaim)
  )
    return null;
  const builder = data.runners[saved.agentId];
  if (
    builder?.agentId !== saved.agentId ||
    builder.issue !== scope.issue ||
    builder.role !== "lead" ||
    builder.serverId !== null ||
    builder.closedAt !== null
  )
    return null;
  if (head === saved.head) return saved;
  // A prepared receipt also covers a push acknowledged by GitHub just before a daemon restart.
  const published = Object.values(data.builderPublications ?? {}).some(
    (receipt) =>
      receipt.issue === scope.issue &&
      receipt.branch === scope.branch &&
      receipt.builderAgentId === saved.agentId &&
      receipt.planId === saved.record.revision &&
      receipt.head === head,
  );
  return published ? saved : null;
}
