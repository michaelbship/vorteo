import type { AgentAddress } from "@getpaseo/protocol/addresses";
import type { Agent } from "@/stores/session-store";
import { isClearableSubagent, managedWorkerGroupOnHost } from "./row-group";
import type { SubagentRow } from "./select";

export { hasFinishedTurn, isClearableSubagent } from "./row-group";

export type ArchiveFinishedStatus =
  | { kind: "idle" }
  | { kind: "archiving"; completedCount: number; totalCount: number }
  | { kind: "failed"; failedCount: number; totalCount: number };

export interface ArchiveFinishedState {
  eligibleCount: number;
  status: ArchiveFinishedStatus;
}

export interface ArchiveFinishedOutcome {
  archivedPaseoIds: string[];
  dismissedProviderIds: string[];
  skippedPaseoIds: string[];
  failures: Array<{ id: string; error: unknown }>;
}

export type ManagedSubagentSnapshot = Pick<
  Agent,
  "id" | "status" | "turn" | "parentAgentId" | "archivedAt" | "lastError"
> & {
  pendingPermissionCount?: number;
  openQuestionCount?: number;
  recordedWait?: boolean;
  unfinishedBelow?: boolean;
  mainFinishRule?: boolean;
};

export interface ArchiveFinishedSubagentsDeps {
  parentAgentId: string;
  getManagedSubagent: (address: AgentAddress) => ManagedSubagentSnapshot | undefined;
  /**
   * `guarded` names the archive the worker was selected under: the daemon's guarded archive for a
   * worker judged by the shared rule, main's plain archive for one judged by main's rule.
   */
  archiveManagedSubagent: (
    address: AgentAddress,
    options: { guarded: boolean },
  ) => Promise<void | false>;
  dismissProviderSubagents: (ids: string[]) => void;
}

export interface ArchiveFinishedSubagents {
  getState(): ArchiveFinishedState;
  setRows(rows: readonly SubagentRow[]): void;
  subscribe(listener: () => void): () => void;
  archiveFinished(confirmed?: readonly AgentAddress[]): Promise<ArchiveFinishedOutcome>;
}

function canArchiveManagedSubagent(
  agent: ManagedSubagentSnapshot | undefined,
  parentAgentId: string,
): boolean {
  if (!agent || agent.archivedAt || agent.parentAgentId !== parentAgentId) return false;
  return managedWorkerGroupOnHost(agent) === "finished";
}

/** The parts of a host connection that decide how Clear finished may archive a worker. */
export interface ClearArchiveConnection {
  /** The handshake of the connection now open; null while connecting or reconnecting. */
  serverInfo(): { features?: { finishedWorkerArchive?: boolean } | null } | null;
  /** Main's archive, which takes the workers below without checking them. */
  archivePlain(address: AgentAddress): Promise<{ archivedAt: string }>;
  /** The daemon's guarded archive; null when it refuses a worker that is not finished. */
  archiveGuarded(address: AgentAddress): Promise<{ archivedAt: string } | null>;
}

/** One Clear request: the worker, and the archive it was selected under. */
export interface ClearArchiveVariables extends AgentAddress {
  /** Selected under the daemon's guarded archive (shared rule), or main's plain one (main's rule). */
  guarded: boolean;
}

/**
 * The function a Clear finished archive mutation runs. It reads the host's handshake when it runs,
 * not when Clear was pressed, and sends only the archive the request was selected under: guarded
 * with guarded, plain with plain. If the host's capability is now different, in either direction,
 * or unknown because no handshake is in, it sends nothing (null): the rows follow the new
 * handshake and the owner can press Clear again. So a request paused offline can never cross a
 * daemon upgrade or rollback.
 */
export function clearArchiveMutationFn(
  connectionFor: (serverId: string) => ClearArchiveConnection | null,
): (request: ClearArchiveVariables) => Promise<{ archivedAt: string } | null> {
  return async ({ guarded, ...address }) => {
    const connection = connectionFor(address.serverId);
    if (!connection) throw new Error("Worker server is unavailable.");
    const info = connection.serverInfo();
    if (!info || (info.features?.finishedWorkerArchive === true) !== guarded) return null;
    if (guarded) return connection.archiveGuarded(address);
    // COMPAT(finishedWorkerArchive): a worker judged by main's rule keeps main's plain archive.
    return connection.archivePlain(address);
  };
}

function eligibleSignature(rows: readonly SubagentRow[]): string {
  return identitySignature(rowIdentities(rows));
}

function managedRowIdentity(address: AgentAddress): string {
  return `paseo:${address.serverId}:${address.agentId}`;
}

function rowIdentity(row: SubagentRow): string {
  return row.kind === "paseo" ? managedRowIdentity(row.address) : `provider:${row.id}`;
}

function rowIdentities(rows: readonly SubagentRow[]): Set<string> {
  return new Set(rows.map(rowIdentity));
}

function identitySignature(ids: ReadonlySet<string>): string {
  return [...ids].sort().join("\0");
}

function emptyOutcome(): ArchiveFinishedOutcome {
  return {
    archivedPaseoIds: [],
    dismissedProviderIds: [],
    skippedPaseoIds: [],
    failures: [],
  };
}

export function createArchiveFinishedSubagents(
  initialRows: readonly SubagentRow[],
  deps: ArchiveFinishedSubagentsDeps,
): ArchiveFinishedSubagents {
  let eligibleRows = initialRows.filter(isClearableSubagent);
  let signature = eligibleSignature(eligibleRows);
  let failedSignature: string | null = null;
  let state: ArchiveFinishedState = {
    eligibleCount: eligibleRows.length,
    status: { kind: "idle" },
  };
  const listeners = new Set<() => void>();

  const publish = () => {
    for (const listener of listeners) listener();
  };
  const setState = (next: ArchiveFinishedState) => {
    state = next;
    publish();
  };

  const setRows = (rows: readonly SubagentRow[]) => {
    const nextEligibleRows = rows.filter(isClearableSubagent);
    const nextSignature = eligibleSignature(nextEligibleRows);
    const eligibilityChanged = signature !== nextSignature;
    eligibleRows = nextEligibleRows;
    signature = nextSignature;

    if (state.status.kind === "failed" && failedSignature !== signature) {
      failedSignature = null;
      setState({ eligibleCount: eligibleRows.length, status: { kind: "idle" } });
      return;
    }
    if (state.eligibleCount !== eligibleRows.length || eligibilityChanged) {
      setState({ ...state, eligibleCount: eligibleRows.length });
    }
  };

  const archiveFinished = (confirmed?: readonly AgentAddress[]) => {
    const addresses = confirmed && new Set(confirmed.map(managedRowIdentity));
    const snapshot = addresses
      ? eligibleRows.filter((row) => addresses.has(rowIdentity(row)))
      : eligibleRows;
    if (state.status.kind === "archiving" || snapshot.length === 0) {
      return Promise.resolve(emptyOutcome());
    }

    const totalCount = snapshot.length;
    setState({
      eligibleCount: eligibleRows.length,
      status: { kind: "archiving", completedCount: 0, totalCount },
    });
    return runArchiveFinished(snapshot, deps, (completedCount) => {
      setState({
        eligibleCount: eligibleRows.length,
        status: { kind: "archiving", completedCount, totalCount },
      });
    }).then(({ outcome, retryableFailureIds }) => {
      failedSignature =
        retryableFailureIds.size > 0 ? identitySignature(retryableFailureIds) : null;
      setState({
        eligibleCount: eligibleRows.length,
        status:
          retryableFailureIds.size > 0
            ? {
                kind: "failed",
                failedCount: retryableFailureIds.size,
                totalCount: retryableFailureIds.size,
              }
            : { kind: "idle" },
      });
      return outcome;
    });
  };

  return {
    getState: () => state,
    setRows,
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    archiveFinished,
  };
}

async function runArchiveFinished(
  rows: readonly SubagentRow[],
  deps: ArchiveFinishedSubagentsDeps,
  reportProgress: (completedCount: number) => void,
): Promise<{ outcome: ArchiveFinishedOutcome; retryableFailureIds: Set<string> }> {
  const providerIds = rows.filter((row) => row.kind === "provider").map((row) => row.id);
  const paseoAddresses = rows.filter((row) => row.kind === "paseo").map((row) => row.address);
  let completedCount = 0;
  const outcome = emptyOutcome();
  const retryableFailureIds = new Set<string>();

  if (providerIds.length > 0) {
    deps.dismissProviderSubagents(providerIds);
    outcome.dismissedProviderIds.push(...providerIds);
    completedCount += providerIds.length;
    reportProgress(completedCount);
  }

  for (const address of paseoAddresses) {
    const id = address.agentId;
    const current = deps.getManagedSubagent(address);
    if (current && canArchiveManagedSubagent(current, deps.parentAgentId)) {
      try {
        const archived = await deps.archiveManagedSubagent(address, {
          guarded: !current.mainFinishRule,
        });
        if (archived === false) outcome.skippedPaseoIds.push(id);
        else outcome.archivedPaseoIds.push(id);
      } catch (error) {
        outcome.failures.push({ id, error });
        if (canArchiveManagedSubagent(deps.getManagedSubagent(address), deps.parentAgentId)) {
          retryableFailureIds.add(managedRowIdentity(address));
        }
      }
    } else {
      outcome.skippedPaseoIds.push(id);
    }
    completedCount += 1;
    reportProgress(completedCount);
  }

  return { outcome, retryableFailureIds };
}
