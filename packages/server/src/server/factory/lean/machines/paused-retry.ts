import { isDeepStrictEqual } from "node:util";

import type { AgentManager } from "../../../agent/agent-manager.js";
import type { AgentStorage } from "../../../agent/agent-storage.js";
import type { WorkspaceRegistry } from "../../../workspace-registry.js";
import { createAppliedSeqStore } from "../../../session-host/applied-store.js";
import { sessionHostPaths } from "../../../session-host/host-files.js";
import type { LeanStateStore, Lease } from "../types.js";
import type { LaunchLedger } from "../runners.js";
import type { PausedCleanupOutcome } from "../runtime.js";
import { createGitClaimStore, type GitClaimStoreOptions } from "./claim-git.js";
import { readSavedHostClaim, releaseSavedHostClaim, type ClaimSnapshot } from "./claims.js";
import { inspectPausedWorktree, verifiedHostBuilderPool } from "./host-worktree-custody.js";

interface ReleaseIntent {
  pauseId: string;
  agentId: string;
  generation: string;
  expiresAt: string;
  head: string;
  nonce: string;
}

interface RetryLedger extends LaunchLedger {
  pausedMachineCleanups?: Record<number, PausedCleanupOutcome>;
  pausedHostReleaseIntents?: Record<number, ReleaseIntent>;
}

interface PausedHostRetry {
  projectId: string;
  pauseId: string;
  installation: string;
  host: Parameters<typeof verifiedHostBuilderPool>[0]["host"];
  state: LeanStateStore;
  now(): Date;
  git: GitClaimStoreOptions;
  readWorkHead(issue: number): Promise<string | null>;
  assertPaused(): Promise<void>;
  agentStorage: Pick<AgentStorage, "get">;
  agentManager: Pick<
    AgentManager,
    "hasInFlightRun" | "cancelAgentRun" | "closeAgent" | "archiveSnapshot"
  > & {
    getAgent(id: string): {
      provider: string;
      workspaceId?: string | null;
      session: { isDurablyHosted?(): boolean } | null;
    } | null;
  };
  workspaces: Pick<WorkspaceRegistry, "get">;
}

function ownsLease(lease: Lease, installation: string): boolean {
  return lease.installation === installation && !lease.released;
}

/** Reopens only the private claim store and the saved checkout. It never attaches a runner. */
export async function retryPausedHostClaims(input: PausedHostRetry): Promise<void> {
  await input.assertPaused();
  const { leases } = await input.state.read(input.projectId);
  const owned = Object.values(leases).filter((lease) => ownsLease(lease, input.installation));
  for (const lease of owned) {
    await retryClaim(input, lease);
  }
}

function requireBoundClaim(
  claim: ClaimSnapshot | null,
  input: {
    lease: Lease;
    installation: string;
    generation: string;
    now: Date;
    previousIntent?: ReleaseIntent;
  },
): ClaimSnapshot {
  if (
    !claim ||
    claim.record.installation !== input.installation ||
    claim.record.generation !== input.generation ||
    new Date(claim.record.expiresAt * 1000).toISOString() !== input.lease.expiresAt
  ) {
    throw new Error("The saved Builder claim changed before pause recovery.");
  }
  const { record } = claim;
  if (
    (record.released && input.previousIntent?.nonce !== record.nonce) ||
    (!record.released && record.expiresAt * 1000 <= +input.now)
  ) {
    throw new Error("Factory pause cannot verify the exact current claim or its release.");
  }
  return claim;
}

async function retryClaim(input: PausedHostRetry, lease: Lease): Promise<void> {
  const { projectId, pauseId, installation, state, host, agentManager, agentStorage, git, now } =
    input;
  const { issue } = lease;
  const branch = `factory/issue-${issue}`;
  const original: RetryLedger = await state.read(projectId);
  const assignments = Object.entries(original.hostBuilderAssignments ?? {}).filter(
    ([id, assignment]) => assignment.issue === issue && original.runners[id]?.closedAt === null,
  );
  if (assignments.length !== 1)
    throw new Error("Factory pause cannot verify a unique saved Builder assignment.");
  const [agentId, assignment] = assignments[0];
  const runner = original.runners[agentId];
  const applied = createAppliedSeqStore(sessionHostPaths(host.paseoHome));
  const refs = createGitClaimStore(git);
  const identity = { repository: git.repository, installation };
  const previousIntent = original.pausedHostReleaseIntents?.[issue];
  const claim = requireBoundClaim(await readSavedHostClaim(identity, refs, issue), {
    lease,
    installation,
    generation: assignment.generation,
    now: now(),
    previousIntent,
  });
  const { generation } = claim.record;

  function requireLedgerBinding(ledger: RetryLedger): void {
    const pending = Object.values(ledger.pendingRunnerLaunches ?? {}).some(
      (launch) => launch.issue === issue && launch.runner.role === "lead",
    );
    const competing = Object.values(ledger.runners).some(
      (candidate) =>
        candidate.agentId !== agentId &&
        candidate.issue === issue &&
        candidate.role === "lead" &&
        candidate.closedAt === null,
    );
    if (
      pending ||
      competing ||
      !isDeepStrictEqual(ledger.hostBuilderAssignments?.[agentId], assignment) ||
      !isDeepStrictEqual(ledger.runners[agentId], runner) ||
      !isDeepStrictEqual(ledger.leases[issue], lease)
    ) {
      throw new Error("The saved Builder assignment changed during pause recovery.");
    }
  }

  async function inspectBuilder() {
    await input.assertPaused();
    requireLedgerBinding(await state.read(projectId));
    const stored = await agentStorage.get(agentId);
    const workspace = await input.workspaces.get(assignment.workspaceId);
    if (
      !stored ||
      !workspace ||
      !runner.installation ||
      assignment.branch !== branch ||
      assignment.account !== runner.account ||
      stored.cwd !== workspace.cwd ||
      stored.factoryRunnerProjectId !== projectId
    )
      throw new Error("Factory pause cannot verify the assigned Host worktree and runner.");
    const paths = await verifiedHostBuilderPool({
      host,
      projectId,
      installation,
      issue,
      runner: { ...runner, installation: runner.installation },
      workspace,
      session: {
        agentId: stored.id,
        workspaceId: stored.workspaceId ?? null,
        provider: stored.provider,
      },
    });
    if (!paths) {
      throw new Error("Factory pause cannot verify the assigned Host worktree and runner.");
    }
    return { stored, ...paths };
  }

  async function inspectSavedHead() {
    const { cwd, repo } = await inspectBuilder();
    const head = await inspectPausedWorktree(cwd, repo, branch, git.repository);
    if (head !== (await input.readWorkHead(issue)))
      throw new Error("The Builder checkout does not match the saved remote commit.");
    return head;
  }

  async function assertStopped(requireArchive: boolean) {
    const { stored } = await inspectBuilder();
    if (
      agentManager.getAgent(agentId) ||
      agentManager.hasInFlightRun(agentId) ||
      stored.lastStatus !== "closed" ||
      (requireArchive && !stored.archivedAt) ||
      (await applied.read(agentId))
    ) {
      throw new Error("Factory pause cannot prove the original Builder stopped.");
    }
    return stored;
  }

  async function quiesceAndArchive() {
    const { stored } = await inspectBuilder();
    const live = agentManager.getAgent(agentId);
    if (live) {
      if (
        claim.record.released ||
        stored.archivedAt ||
        live.provider !== stored.provider ||
        live.workspaceId !== stored.workspaceId
      )
        throw new Error("The loaded Builder does not match its saved pause assignment.");
      const cancellation = await agentManager.cancelAgentRun(agentId, { reason: "manual" });
      if (cancellation.status === "refused" || agentManager.hasInFlightRun(agentId))
        throw new Error("The original Builder did not stop running.");
    } else {
      await assertStopped(claim.record.released);
    }
    const head = await inspectSavedHead();
    if (live) {
      await assertClaim();
      const hosted = live.session?.isDurablyHosted?.() || Boolean(await applied.read(agentId));
      await agentManager.closeAgent(agentId, hosted ? { onlyIfIdle: true } : undefined);
    }
    const closed = await assertStopped(claim.record.released);
    if (!closed.archivedAt) {
      await assertClaim();
      await agentManager.archiveSnapshot(agentId, now().toISOString());
    }
    return head;
  }
  const savedHead = await quiesceAndArchive();
  await assertSavedAndStopped();

  async function assertClaim() {
    const current = await readSavedHostClaim(identity, refs, issue);
    if (!isDeepStrictEqual(current, claim) || !current || current.record.expiresAt * 1000 <= +now())
      throw new Error("The saved Builder claim changed during pause recovery.");
  }

  async function assertSavedAndStopped() {
    await assertStopped(true);
    if ((await inspectSavedHead()) !== savedHead)
      throw new Error("The saved Builder checkout changed during pause recovery.");
  }

  const binding = { pauseId, agentId, generation, expiresAt: lease.expiresAt, head: savedHead };
  function matchesIntent(intent: ReleaseIntent | undefined, nonce: string) {
    return isDeepStrictEqual(intent, { ...binding, nonce });
  }
  if (claim.record.released) {
    if (!matchesIntent(previousIntent, claim.record.nonce))
      throw new Error("The released claim does not match the saved pause release intent.");
  } else {
    await releaseSavedHostClaim(
      {
        ...identity,
        now,
        readWorkHead: input.readWorkHead,
        assertPaused: assertSavedAndStopped,
        async saveReleaseIntent(nonce) {
          await state.mutate(projectId, (ledger: RetryLedger) => {
            requireLedgerBinding(ledger);
            (ledger.pausedHostReleaseIntents ??= {})[issue] = { ...binding, nonce };
          });
        },
        openReleaseStore: (authorizePush) =>
          createGitClaimStore({
            ...git,
            async chargeMutation() {
              const token = await git.chargeMutation();
              await authorizePush();
              return token;
            },
          }),
      },
      { issue, claimRevision: claim.revision, claimGeneration: generation, savedHead },
    );
  }
  const released = await readSavedHostClaim(identity, refs, issue);
  await assertSavedAndStopped();
  await state.mutate(projectId, (ledger: RetryLedger) => {
    requireLedgerBinding(ledger);
    if (
      !released?.record.released ||
      released.record.installation !== installation ||
      released.record.generation !== generation ||
      released.record.expiresAt !== claim.record.expiresAt ||
      released.record.submission !== null ||
      !matchesIntent(ledger.pausedHostReleaseIntents?.[issue], released.record.nonce)
    )
      throw new Error("Factory pause could not confirm the exact claim release.");
    ledger.runners[agentId].closedAt = now().toISOString();
    ledger.runners[agentId].closeReason = "Factory reconciled this paused Builder.";
    ledger.leases[issue].released = true;
    (ledger.pausedMachineCleanups ??= {})[issue] = {
      issue,
      claimGeneration: generation,
      archivedBuilderId: agentId,
      result: { kind: "released", savedHead },
    };
    delete ledger.pausedHostReleaseIntents?.[issue];
  });
}
