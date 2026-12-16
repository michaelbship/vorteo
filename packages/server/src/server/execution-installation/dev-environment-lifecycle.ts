import type { ReportMigrationProgress } from "./dev-migration-progress.js";
import { createHash, randomUUID } from "node:crypto";
import { lstat, mkdir, open, readFile, realpath, rm } from "node:fs/promises";
import os from "node:os";
import { readPrivateBootstrapConfigurationBytes } from "./coordinator-bootstrap-private-configuration.js";
import path from "node:path";
import type {
  KeptFromHostConversation,
  DevEnvironmentStatus,
  DevEnvironmentChange,
} from "@getpaseo/protocol/dev-environment";
import { parseInstallationConfig, type InstallationConfig } from "./config.js";
import { connectInstallationDaemon } from "./daemon.js";
import type { RunningDevAgents } from "./dev-environment-idle.js";
import {
  countRunningContainers,
  devContainerRunning,
  devDockerArchiveIn,
  devDockerCommand,
  identifyDevContainer,
  isDockerDesktopEngine,
  preserveDevLayer,
  quitDockerDesktop,
  type DevDockerArchiveIn,
  type DevDockerCommand,
  type DockerQuitResult,
} from "./dev-environment-docker.js";
import { recoverCompletedImage } from "./dev-recovery-image.js";
import {
  abandonLegacyAutostartRestore,
  clearLegacyAutostartJournal,
  disableLegacyAutostart,
  legacyAutostartRestoreProblem,
  readLegacyAutostartJournal,
  removeWorkerBlockFromStoppedContainer,
  restoreLegacyAutostart,
} from "./dev-legacy-autostart.js";
import {
  DevEnvironmentConflict,
  type DevContainerTarget,
  readDevEnvironmentJournal,
  writeDevEnvironmentRecord,
  type DevEnvironmentRecord,
} from "./dev-environment-state.js";
import {
  convertLegacyDevToNode,
  inspectLegacyDevData,
  migrateLegacyDevData,
  resolveDevMigrationSource,
  resolveDevMigrationSourceFromContainer,
  resolveHostPaseoHome,
  verifyMigrationReceiptAndBackup,
} from "./dev-migration.js";
import { loadPersistedExclusions } from "./dev-migration-engine.js";
import { readDevRegistryImportStatus } from "../migrations/dev-registry-import.migration.js";
import type { DirFdSessionOptions, Python3Availability } from "./dev-migration-dirfd.js";
import { readOptionalPriorReceipt } from "./dev-migration-verify.js";
export { DevEnvironmentConflict } from "./dev-environment-state.js";

interface LifecycleOptions {
  configFile: string;
  setupFile?: string;
  /** Check running maintenance and active work under the same admission gate as its producers. */
  assertIdle: (expectedDevEnabled: boolean) => Promise<void>;
  /** Notify the tracked coordinator to apply the persisted topology. */
  activateConfig: () => Promise<void>;
  /** Only supply when new Dev work is fenced and the identified daemon has drained. Without
   * this proof, a running container must be stopped before removal can proceed. */
  withIdleContainer?: (
    config: InstallationConfig,
    containerId: string,
    action: () => Promise<void>,
  ) => Promise<void>;
  /** Read-only probe for running agent names when the Dev container is still running. */
  inspectRunningAgents?: (config: InstallationConfig) => Promise<string[]>;
  /**
   * The same probe with full agent IDs, and with "could not ask" told apart from "no agents".
   * A confirmed stop is checked against this; `inspectRunningAgents` remains for callers that
   * only have names.
   */
  probeRunningAgents?: (config: InstallationConfig) => Promise<RunningDevAgents>;
  inspectResume?: (config: InstallationConfig, serverId: string) => Promise<void>;
  dockerCommand?: DevDockerCommand;
  /** Test hook for copying an archive into the container (the supervisor config edit). */
  dockerArchiveIn?: DevDockerArchiveIn;
  /** Test hook replacing the macOS request that quits Docker Desktop. */
  quitDocker?: () => Promise<DockerQuitResult | void>;
  /** Optional override for host OS home in migration tests. */
  hostOsHome?: string;
  /** Optional test hook for dir_fd helper timeout / stalling simulation. */
  dirFdOptions?: Pick<DirFdSessionOptions, "timeoutMs" | "helperScriptOverride">;
  /** Optional test hook for Python 3 availability checks. */
  python3Check?: () => Promise<Python3Availability>;
  /** Optional version-pinned worker payload directory (defaults to Host staged/built payload). */
  workerPayloadDir?: string;
  /** Optional retry tuning for live worker health verification in tests. */
  liveRetryCount?: number;
  liveRetryDelayMs?: number;
  /** Optional test tuning for how long a Host-started container's supervisor is awaited. */
  supervisorWaitMs?: number;
}

function withUpdatedMigrationResult(
  status: DevEnvironmentStatus,
  patch: Partial<NonNullable<NonNullable<DevEnvironmentStatus["migration"]>["result"]>>,
): DevEnvironmentStatus {
  const migration = status.migration;
  if (!migration?.result) return status;
  return {
    ...status,
    migration: {
      ...migration,
      result: { ...migration.result, ...patch },
    },
  };
}

function receiptMatchesCurrentStage(
  status: DevEnvironmentStatus,
  receipt: Awaited<ReturnType<typeof readDevRegistryImportStatus>>["receipt"],
): receipt is Extract<
  NonNullable<Awaited<ReturnType<typeof readDevRegistryImportStatus>>["receipt"]>,
  { status: "applied" }
> {
  const migration = status.migration;
  if (receipt?.status !== "applied" || !migration?.result) return false;
  if (receipt.sourceDigest !== migration.sourceDigest) return false;
  const expectedImportId = migration.result.stagedImportId;
  return !expectedImportId || receipt.importId === expectedImportId;
}

/** Adds what only the Host's own files know: an unfinished conversion and a pending import. */
async function applyLiveMigrationStatus(
  config: InstallationConfig,
  status: DevEnvironmentStatus,
): Promise<DevEnvironmentStatus> {
  const journal = await readLegacyAutostartJournal(config.stateDir);
  const restoreProblem = await legacyAutostartRestoreProblem(config.stateDir);
  const withConversion: DevEnvironmentStatus =
    journal || restoreProblem
      ? {
          ...status,
          interruptedConversion: restoreProblem ? { restoreProblem } : {},
        }
      : status;
  return applyLiveImportStatus(config, withConversion);
}

async function applyLiveImportStatus(
  config: InstallationConfig,
  status: DevEnvironmentStatus,
): Promise<DevEnvironmentStatus> {
  if (!status.migration?.result?.registryImportPending) return status;
  const hostPaseoHome = config.deployment?.hostHome ?? config.host.startupValidation?.home;
  if (!hostPaseoHome) return status;
  const importStatus = await readDevRegistryImportStatus(hostPaseoHome);
  if (importStatus.pendingFileExists) {
    return importStatus.receipt?.status === "failed"
      ? withUpdatedMigrationResult(status, { registryImportError: importStatus.receipt.error })
      : status;
  }
  if (receiptMatchesCurrentStage(status, importStatus.receipt)) {
    const skippedItems =
      importStatus.receipt.skippedItems ?? importStatus.receipt.skippedConversations ?? [];
    if (skippedItems.length > 0) {
      return withUpdatedMigrationResult(status, {
        registryImportPending: false,
        registryImportSkippedCount: skippedItems.length,
        registryImportSkippedItems: skippedItems,
        registryImportError: `Host startup skipped ${skippedItems.length} staged Dev item(s). Reconcile or leave them out and re-run migration before removing the Dev container.`,
      });
    }
    return withUpdatedMigrationResult(status, {
      registryImportPending: false,
      registryImportError: undefined,
      registryImportSkippedCount: 0,
      registryImportSkippedItems: [],
    });
  }
  if (importStatus.receipt?.status === "failed") {
    return withUpdatedMigrationResult(status, {
      registryImportPending: false,
      registryImportError: importStatus.receipt.error,
    });
  }
  return status;
}

function snapshot(options: LifecycleOptions) {
  const raw = readPrivateBootstrapConfigurationBytes(
    options.configFile,
    process.getuid!(),
  ).toString("utf8");
  const config = parseInstallationConfig(raw);
  const record = readDevEnvironmentJournal(config.stateDir, config.public.installationId);
  const environment = config.public.environments.find((entry) => entry.kind === "container");
  if (environment && record && record.environmentId !== environment.serverId)
    throw new DevEnvironmentConflict(
      "Dev's identity changed. Review its registration before continuing.",
    );
  const revision = createHash("sha256")
    .update(raw)
    .update(record?.revision ?? "")
    .digest("hex");
  const state = record?.state ?? (environment ? "active" : "not-installed");
  const environmentId = environment?.serverId ?? record?.environmentId;
  const status: DevEnvironmentStatus = {
    state,
    revision,
    environmentId,
    containerName: record?.target?.containerId.slice(0, 12),
    detail: record?.detail,
    recoveryImageId: record?.recoveryImageId,
    capabilities: lifecycleCapabilities(state, record),
    ...(record?.migration ? { migration: record.migration } : {}),
  };
  return { config, record, status };
}
type Snapshot = ReturnType<typeof snapshot>;

function lifecycleCapabilities(
  state: DevEnvironmentStatus["state"],
  record: DevEnvironmentRecord | undefined,
): NonNullable<DevEnvironmentStatus["capabilities"]> {
  return {
    excludeAllConflicts: true,
    stopContainer: true,
    recoverLegacyHistory: true,
    migrationPolling: true,
    // Quitting Docker is offered only once the container is gone and its engine is known.
    quitDocker: process.platform === "darwin" && state === "removed" && Boolean(record?.target),
  };
}

function isPidDead(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return false;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "ESRCH";
  }
}

async function tryClearStaleTransitionLock(file: string): Promise<boolean> {
  let before;
  try {
    before = await lstat(file);
    if (!before.isFile() || before.isSymbolicLink()) return false;
    const raw = await readFile(file, "utf8");
    const parsed = JSON.parse(raw) as { pid?: unknown; kind?: unknown };
    // Required #5: Never clear an installer lock ({ pid } without kind === "dev-environment").
    if (parsed.kind !== "dev-environment") return false;
    if (typeof parsed.pid !== "number" || !isPidDead(parsed.pid)) return false;
    const after = await lstat(file);
    if (after.ino !== before.ino || after.dev !== before.dev) return false;
    await rm(file);
    return true;
  } catch {
    return false;
  }
}

async function acquireTransitionLock(config: InstallationConfig) {
  const dir = config.deployment
    ? path.join(config.deployment.installRoot, "state")
    : config.stateDir;
  await mkdir(dir, { recursive: true, mode: 0o700 });
  const file = path.join(dir, "upgrade.lock");
  let fd;
  for (let attempt = 0; attempt < 2; attempt += 1) {
    try {
      fd = await open(file, "wx", 0o600);
      break;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
      if (attempt === 0 && (await tryClearStaleTransitionLock(file))) continue;
      throw new DevEnvironmentConflict(
        "An installation update or Dev environment change holds the installation lock.",
      );
    }
  }
  if (!fd) {
    throw new DevEnvironmentConflict(
      "An installation update or Dev environment change holds the installation lock.",
    );
  }
  const identity = await fd.stat();
  try {
    await fd.writeFile(JSON.stringify({ pid: process.pid, kind: "dev-environment" }) + "\n");
  } finally {
    await fd.close();
  }
  return async () => {
    const current = await lstat(file).catch(() => null);
    if (current && current.ino === identity.ino && current.dev === identity.dev) await rm(file);
  };
}

async function verifyResume(config: InstallationConfig, serverId: string) {
  const daemon = await connectInstallationDaemon(config, "container");
  try {
    if (daemon.getLastServerInfoMessage()?.serverId !== serverId)
      throw new DevEnvironmentConflict("The running Dev server does not match this installation.");
  } finally {
    await daemon.close();
  }
}

/**
 * A confirmed stop interrupts running Dev agents, so the confirmation is bound to what the owner
 * was shown. An agent running now whose full ID was not acknowledged refuses the stop, and so
 * does a Dev daemon that cannot be asked unless the owner confirmed knowing that.
 */
function assertRunningAgentsAcknowledged(running: RunningDevAgents, request: DevEnvironmentChange) {
  if (!running.reachable) {
    if (request.acknowledgedAgentsUnknown === true) return;
    throw new DevEnvironmentConflict(
      "Vorteo could not ask Dev which agents are running. Confirm stopping the Dev container again; any work running in Dev will be interrupted.",
    );
  }
  const seen = new Set(request.acknowledgedRunningAgents ?? []);
  const unseen = running.agents.filter((agent) => !seen.has(agent.id));
  if (unseen.length > 0)
    throw new DevEnvironmentConflict(
      `Dev has running agent(s) that were not in your confirmation: ${unseen
        .slice(0, 5)
        .map((agent) => agent.label)
        .join(
          ", ",
        )}${unseen.length > 5 ? ` (+${unseen.length - 5} more)` : ""}. Confirm stopping the Dev container again.`,
    );
}

/** Adds a move's kept-from-Host conversations to the accumulated set, newest facts per path. */
function mergeKeptFromHost(
  pending: KeptFromHostConversation[] | undefined,
  latest: KeptFromHostConversation[] | undefined,
): KeptFromHostConversation[] | undefined {
  const byPath = new Map((pending ?? []).map((item) => [item.path, item] as const));
  for (const item of latest ?? []) byPath.set(item.path, item);
  return byPath.size > 0 ? [...byPath.values()] : undefined;
}

function stillAcknowledged(
  acknowledged: readonly string[] | undefined,
  pending: KeptFromHostConversation[] | undefined,
  latest: KeptFromHostConversation[] | undefined,
): string[] {
  const before = new Map((pending ?? []).map((item) => [item.path, item.devSha256] as const));
  const changed = new Set(
    (latest ?? [])
      .filter((item) => !item.devSha256 || before.get(item.path) !== item.devSha256)
      .map((item) => item.path),
  );
  return (acknowledged ?? []).filter((item) => !changed.has(item));
}

function formatStoppedContainerRequiredError(runningAgents: string[]): string {
  const agentList =
    runningAgents.length > 0
      ? ` Running agent(s): ${runningAgents.slice(0, 5).join(", ")}${runningAgents.length > 5 ? ` (+${runningAgents.length - 5} more)` : ""}.`
      : "";
  return `The legacy Dev container is still running.${agentList} Vorteo must stop it before copying so its data cannot change mid-copy. Confirm stopping the Dev container to continue, or reload Vorteo if it offers no confirmation.`;
}

class Transition {
  private record: DevEnvironmentRecord;
  private readonly run: DevDockerCommand;
  private readonly archiveIn: DevDockerArchiveIn;
  constructor(
    private readonly options: LifecycleOptions,
    private readonly input: Snapshot,
    private readonly onProgress?: ReportMigrationProgress,
  ) {
    if (!input.status.environmentId)
      throw new DevEnvironmentConflict("No managed Dev environment is installed.");
    this.record = input.record ?? {
      version: 1,
      state: "active",
      revision: randomUUID(),
      environmentId: input.status.environmentId,
      installationId: input.config.public.installationId,
    };
    this.run = options.dockerCommand ?? devDockerCommand;
    this.archiveIn = options.dockerArchiveIn ?? devDockerArchiveIn;
  }
  async save(change: Partial<DevEnvironmentRecord>) {
    const next = { ...this.record, ...change, revision: randomUUID() };
    await writeDevEnvironmentRecord(this.input.config.stateDir, next);
    this.record = next;
  }
  identify(options?: { allowComposeReplacement?: boolean }) {
    return identifyDevContainer(
      this.input.config,
      this.options.configFile,
      this.options.setupFile,
      this.record.target,
      this.run,
      options,
    );
  }
  async ignore() {
    if (this.record.state !== "active")
      throw new DevEnvironmentConflict("Only an active Dev environment can be ignored.");
    // This must complete even if the Docker engine is stopped or hung.
    await this.save({ state: "ignored", detail: undefined });
  }
  async resume() {
    if (this.record.state !== "ignored")
      throw new DevEnvironmentConflict("Only an ignored Dev environment can resume.");
    const target = await this.identify();
    if (!target || !(await devContainerRunning(target, this.run)))
      throw new DevEnvironmentConflict(
        "Start the registered Dev container in Docker before resuming it.",
      );
    await (this.options.inspectResume ?? verifyResume)(
      this.input.config,
      this.record.environmentId,
    );
    await this.save({ state: "active", target, detail: undefined });
  }
  /**
   * Stops the identified Dev container by ID after the owner confirmed it, waiting up to 90
   * seconds for its daemon to shut down. Running Dev agents are interrupted; the wizard names
   * them before asking.
   */
  private async stopConfirmedContainer(target: DevContainerTarget) {
    // `-t`, not `--timeout`: Docker 24 and earlier reject the long spelling.
    await this.run(target, ["container", "stop", "-t", "90", target.containerId]);
    if (await devContainerRunning(target, this.run))
      throw new DevEnvironmentConflict(
        "Docker did not stop the Dev container. Check Docker and retry.",
      );
  }
  /** Asks the running Dev daemon for its agents; a name-only probe counts as reachable. */
  private async probeRunningAgents(): Promise<RunningDevAgents> {
    if (this.options.probeRunningAgents)
      return this.options
        .probeRunningAgents(this.input.config)
        .catch(() => ({ reachable: false, agents: [] }));
    if (!this.options.inspectRunningAgents) return { reachable: true, agents: [] };
    try {
      const labels = await this.options.inspectRunningAgents(this.input.config);
      return { reachable: true, agents: labels.map((label) => ({ id: label, label })) };
    } catch {
      return { reachable: false, agents: [] };
    }
  }
  /** Stops a running container for a confirmed request, bound to the agents the owner saw. */
  private async stopForConfirmedRequest(request: DevEnvironmentChange) {
    if (request.confirmStopContainer !== true) return false;
    const target = await this.identify({ allowComposeReplacement: true });
    if (!target || !(await devContainerRunning(target, this.run))) return false;
    assertRunningAgentsAcknowledged(await this.probeRunningAgents(), request);
    await this.stopConfirmedContainer(target);
    return true;
  }
  async remove(options?: { reverifyAfterStop?: () => Promise<void> }) {
    const target = await this.identify({ allowComposeReplacement: true });
    if (!target) {
      // A successful engine inventory, unlike a failed inspect/connection, proves absence.
      await this.save({ state: "removed", detail: undefined });
      return;
    }
    await this.save({ target, detail: undefined });
    if (await devContainerRunning(target, this.run)) {
      if (!this.options.withIdleContainer)
        throw new DevEnvironmentConflict(
          "Stop the managed Dev container when its work is finished, then retry removal.",
        );
      await this.options.withIdleContainer(this.input.config, target.containerId, async () => {
        await this.run(target, ["container", "stop", "-t", "90", target.containerId]);
      });
      // Dev could still write while it shut down: check the migration again before removing.
      await options?.reverifyAfterStop?.();
    }
    this.onProgress?.({
      phase: "finish",
      group: "receipt",
      processed: 0,
      total: 0,
      removalStep: "image",
    });
    const prior = this.input.record;
    const previousImage =
      prior?.state === "removing" &&
      prior.target?.containerId === target.containerId &&
      prior.migration?.migratedAt
        ? await recoverCompletedImage(target, this.run, prior.migration.migratedAt)
        : undefined;
    const recoveryImageId = previousImage ?? (await preserveDevLayer(target, this.run));
    await this.save({ recoveryImageId });
    // Never force a running container, delete a volume, or address something by a mutable name.
    this.onProgress?.({
      phase: "finish",
      group: "receipt",
      processed: 0,
      total: 0,
      removalStep: "remove",
    });
    await this.run(target, ["container", "rm", target.containerId]);
    if (await this.identify({ allowComposeReplacement: true }))
      throw new DevEnvironmentConflict(
        "Docker has not confirmed removal of the managed Dev container.",
      );
    // The container is gone; nothing is left to restore into.
    await clearLegacyAutostartJournal(this.input.config.stateDir);
    await this.save({ state: "removed", detail: undefined });
  }
  private async checkRunningContainerState(): Promise<{
    running: boolean;
    runningAgents: string[];
    probe?: RunningDevAgents;
  }> {
    let target;
    try {
      target = await this.identify({ allowComposeReplacement: true });
    } catch {
      return { running: false, runningAgents: [] };
    }
    if (!target) return { running: false, runningAgents: [] };
    let running = false;
    try {
      running = await devContainerRunning(target, this.run);
    } catch {
      return { running: false, runningAgents: [] };
    }
    if (!running) return { running: false, runningAgents: [] };
    const probe = await this.probeRunningAgents();
    return { running: true, runningAgents: probe.agents.map((agent) => agent.label), probe };
  }
  private async resolveMigrationSource(withProjectBinds = false) {
    const direct = await resolveDevMigrationSource(this.input.config);
    if (direct.kind !== "unavailable") {
      if (!withProjectBinds) return direct;
      const target = await this.identify({ allowComposeReplacement: true });
      if (!target) return direct;
      const mounted = await resolveDevMigrationSourceFromContainer({
        target,
        run: this.run,
        expectedServerId: this.record.environmentId,
      });
      return mounted.devPaseoHome &&
        direct.devPaseoHome &&
        (await realpath(mounted.devPaseoHome)) === (await realpath(direct.devPaseoHome))
        ? { ...direct, projectBinds: mounted.projectBinds }
        : direct;
    }
    if (
      this.input.config.deployment?.containerHome ||
      this.input.config.deployment?.containerDirectory
    ) {
      return direct;
    }
    const target = await this.identify({ allowComposeReplacement: true });
    if (!target)
      return { kind: "unavailable" as const, unavailableReason: "container-absent" as const };
    return resolveDevMigrationSourceFromContainer({
      target,
      run: this.run,
      expectedServerId: this.record.environmentId,
    });
  }
  async inspectMigration() {
    const source = await this.resolveMigrationSource();
    const hostPaseoHome = resolveHostPaseoHome(this.input.config);
    const inventory = await inspectLegacyDevData({
      onProgress: this.onProgress,
      source,
      hostPaseoHome,
      dirFdOptions: this.options.dirFdOptions,
      python3Check: this.options.python3Check,
    });
    const containerState = await this.checkRunningContainerState();
    if (containerState.running) {
      inventory.devContainerRunning = true;
      if (containerState.runningAgents.length > 0) {
        inventory.runningAgents = containerState.runningAgents;
        inventory.runningAgentIds = containerState.probe?.agents.map((agent) => agent.id);
      }
      if (containerState.probe && !containerState.probe.reachable)
        inventory.runningAgentsUnknown = true;
    }
    const prevStage = this.record.migration?.stage;
    const stage =
      prevStage === "migrated" || prevStage === "converted" ? prevStage : ("inspected" as const);
    await this.save({
      migration: {
        ...this.record.migration,
        stage,
        sourceDigest: inventory.sourceDigest,
        inspectedAt: new Date().toISOString(),
        inventory,
      },
    });
  }
  async migrateData(request: DevEnvironmentChange) {
    // Design Change A + Required #4: Fail closed on identification errors; refuse if container is running.
    const target = await this.identify({ allowComposeReplacement: true });
    if (target && (await devContainerRunning(target, this.run))) {
      const running = await this.probeRunningAgents();
      if (request.confirmStopContainer !== true)
        throw new DevEnvironmentConflict(
          formatStoppedContainerRequiredError(running.agents.map((agent) => agent.label)),
        );
      assertRunningAgentsAcknowledged(running, request);
      // Nothing is saved before the copy succeeds: a failed stop or copy must leave the
      // revision the wizard holds valid, so its next request is not refused as stale.
      await this.stopConfirmedContainer(target);
    }
    // Stopped now: undo an unfinished conversion's config edit. A failure never blocks a move.
    if (target) await this.restoreInterruptedConversion(target).catch(() => null);
    const source = await this.resolveMigrationSource(request.recoverLegacyHistory);
    const hostPaseoHome = resolveHostPaseoHome(this.input.config);
    const backupBaseDir = this.input.config.deployment
      ? path.join(this.input.config.deployment.installRoot, "state", "dev-migrations")
      : path.join(this.input.config.stateDir, "dev-migrations");
    const hostServerId = this.input.config.public.environments.find(
      (entry) => entry.kind === "host",
    )?.serverId;
    const migrated = await migrateLegacyDevData({
      onProgress: this.onProgress,
      source,
      hostPaseoHome,
      hostOsHome: this.options.hostOsHome,
      stateDir: this.input.config.stateDir,
      backupBaseDir,
      hostProjectsRoot: request.hostProjectsRoot,
      recoverLegacyHistory: request.recoverLegacyHistory,
      devServerId: this.record.environmentId,
      hostServerId,
      excludeConflictPaths: request.excludeConflictPaths,
      excludeAllConflicts: request.excludeAllConflicts === true,
      clearExcludedPaths: request.clearExcludedPaths,
      resetExclusions: request.resetExclusions === true,
      dirFdOptions: this.options.dirFdOptions,
      python3Check: this.options.python3Check,
    });
    // A restart policy or an engine restart can bring the container back mid-copy.
    if (target && (await devContainerRunning(target, this.run)))
      throw new DevEnvironmentConflict(
        "The Dev container started again while its data was being copied, so the copy may be incomplete. Move data to Host again.",
      );
    await this.save({
      migration: {
        ...this.record.migration,
        stage: "migrated",
        sourceDigest: migrated.result.sourceDigest,
        migratedAt: new Date().toISOString(),
        backupDir: migrated.backupDir,
        receiptPath: migrated.receiptPath,
        result: migrated.result,
        // Accumulated, never replaced: a repeat move records the new Dev hash, so the move
        // after it reports nothing for an item the owner has not been asked about yet.
        keptFromHostPending: mergeKeptFromHost(
          this.record.migration?.keptFromHostPending,
          migrated.result.keptFromHostConversations,
        ),
        // A conversation that changed again is asked about again. One left out for good is
        // reported by every move; it is asked about again only when Dev's copy differs.
        keptFromHostAcknowledged: stillAcknowledged(
          this.record.migration?.keptFromHostAcknowledged,
          this.record.migration?.keptFromHostPending,
          migrated.result.keptFromHostConversations,
        ),
      },
    });
  }
  /** Kept-from-Host conversations the owner has not acknowledged for a cutover. */
  private unacknowledgedKeptFromHost(): KeptFromHostConversation[] {
    const acknowledged = new Set(this.record.migration?.keptFromHostAcknowledged ?? []);
    return (this.record.migration?.keptFromHostPending ?? []).filter(
      (item) => !acknowledged.has(item.path),
    );
  }
  /**
   * Records the owner's acknowledgement on the Host, so a retry of the same cutover does not
   * need it again. Accepted only for exactly the set the Host holds: a list that changed since
   * the dialog was shown is refused and asked about again.
   */
  private async acknowledgeKeptFromHost(paths: readonly string[] | undefined) {
    if (!paths) return;
    const pending = this.unacknowledgedKeptFromHost().map((item) => item.path);
    const same = pending.length === paths.length && pending.every((item) => paths.includes(item));
    if (!same)
      throw new DevEnvironmentConflict(
        "The conversations kept from the Host changed since you confirmed. Review the list and confirm again.",
      );
    if (pending.length === 0) return;
    await this.save({
      migration: {
        ...this.record.migration!,
        keptFromHostAcknowledged: [
          ...(this.record.migration?.keptFromHostAcknowledged ?? []),
          ...pending,
        ],
      },
    });
  }
  private assertSavedMigrationClean() {
    const result = this.record.migration?.result;
    const kept = this.unacknowledgedKeptFromHost().length;
    if (kept > 0) {
      throw new DevEnvironmentConflict(
        `${kept} conversation(s) changed in Dev after the Host imported them. The Host's threads are kept; Dev's newer copies are in the migration backup. Confirm that before cutover, or reload Vorteo if it offers no confirmation.`,
      );
    }
    if ((result?.conflictsCount ?? 0) > 0) {
      throw new DevEnvironmentConflict(
        `Migration reported ${result?.conflictsCount} conflict(s). Leave them out or reconcile them and re-run migration before cutover.`,
      );
    }
    if ((result?.unreadableEntries ?? 0) > 0) {
      throw new DevEnvironmentConflict(
        `Migration reported ${result?.unreadableEntries} unreadable Dev entry(ies). Fix permissions or leave them out and re-run migration before cutover.`,
      );
    }
  }
  private async assertMigratedEvidenceFresh(input: {
    expectedDigest: string;
    expectedFileCount: number;
    hostPaseoHome: string;
  }) {
    const mig = this.record.migration;
    if (mig?.stage !== "migrated" || !mig.backupDir || !mig.receiptPath) {
      throw new DevEnvironmentConflict(
        "Verified Dev data migration and backup are required before destructive Dev cutover or removal.",
      );
    }
    if (mig.sourceDigest !== input.expectedDigest) {
      throw new DevEnvironmentConflict(
        "Legacy Dev data changed after migration. Re-run data migration before destructive cutover or removal.",
      );
    }
    await verifyMigrationReceiptAndBackup({
      onProgress: this.onProgress,
      receiptPath: mig.receiptPath,
      expectedBackupDir: mig.backupDir,
      expectedSourceDigest: input.expectedDigest,
      hostPaseoHome: input.hostPaseoHome,
      hostOsHome: this.options.hostOsHome ?? os.homedir(),
      expectedFileCount: input.expectedFileCount,
    });
  }
  private assertUnavailableSourceAllowedForCutover(
    mode: "convert" | "remove",
    unavailableReason: "container-absent" | "no-bind-mount" | undefined,
    confirmWithoutDataMigration?: boolean,
  ) {
    if (mode === "remove" && confirmWithoutDataMigration === true) {
      if (unavailableReason === "container-absent" || unavailableReason === "no-bind-mount") {
        return;
      }
      throw new DevEnvironmentConflict(
        "Configured Dev data directory is missing on this Host (for example, an unmounted disk). Restore access and rescan before removing.",
      );
    }
    if (
      mode === "convert" ||
      Boolean(this.input.config.deployment?.containerHome) ||
      Boolean(this.record.migration) ||
      !this.input.config.deployment?.containerDirectory
    ) {
      throw new DevEnvironmentConflict(
        "Legacy Dev data directory could not be located on this Host; readable inventory and verified migration are required before destructive cutover or removal.",
      );
    }
  }
  private async assertUnreadableEntriesCleared(
    currentInv: {
      unreadableEntries?: number;
      unreadablePaths?: string[];
    },
    hostPaseoHome: string,
  ) {
    const count = currentInv.unreadableEntries ?? 0;
    if (count === 0) return;
    const priorReceipt = this.record.migration?.receiptPath
      ? await readOptionalPriorReceipt(this.record.migration.receiptPath)
      : undefined;
    const persisted = await loadPersistedExclusions(hostPaseoHome);
    const excluded = new Set([...(priorReceipt?.excludedPaths ?? []), ...persisted]);
    const paths = currentInv.unreadablePaths ?? [];
    const unexcluded = paths.filter((p) => !excluded.has(p));
    if (unexcluded.length > 0 || paths.length < count) {
      throw new DevEnvironmentConflict(
        `Legacy Dev source has ${count} unreadable entry(ies). Fix permissions or leave them out in migration before cutover.`,
      );
    }
  }
  async assertMigrationReconciledForCutover(
    mode: "convert" | "remove",
    options?: { confirmWithoutDataMigration?: boolean },
  ) {
    this.assertSavedMigrationClean();
    const source = await this.resolveMigrationSource();
    if (source.kind === "unavailable") {
      this.assertUnavailableSourceAllowedForCutover(
        mode,
        source.unavailableReason,
        options?.confirmWithoutDataMigration,
      );
      return;
    }
    const hostPaseoHome =
      this.input.config.deployment?.hostHome ?? this.input.config.host.startupValidation?.home;
    if (!hostPaseoHome) {
      throw new DevEnvironmentConflict(
        "Host data directory is not configured; cannot verify Dev migration before destructive cutover or removal.",
      );
    }
    const currentInv = await inspectLegacyDevData({
      onProgress: this.onProgress,
      source,
      hostPaseoHome,
      dirFdOptions: this.options.dirFdOptions,
      python3Check: this.options.python3Check,
    });
    if (currentInv.python3Missing) {
      throw new DevEnvironmentConflict(
        currentInv.python3Detail ?? "Python 3 is required to verify Dev data before cutover.",
      );
    }
    await this.assertUnreadableEntriesCleared(currentInv, hostPaseoHome);
    const totalFiles =
      currentInv.conversations +
      currentInv.journals +
      currentInv.requests +
      currentInv.uploads +
      currentInv.creations +
      currentInv.projects +
      currentInv.schedules +
      (currentInv.messageQueues ?? 0) +
      currentInv.providerFiles;
    if (totalFiles > 0) {
      if (!currentInv.sourceDigest) {
        throw new DevEnvironmentConflict(
          "Legacy Dev source digest could not be computed; re-inspect and re-run migration.",
        );
      }
      await this.assertMigratedEvidenceFresh({
        expectedDigest: currentInv.sourceDigest,
        expectedFileCount: totalFiles,
        hostPaseoHome,
      });
    }
  }
  async convertToNode(request: DevEnvironmentChange) {
    if (request.confirmConvert !== true)
      throw new DevEnvironmentConflict(
        "Confirm conversion before replacing the Dev environment with a Node.",
      );
    if (this.record.state !== "active" && this.record.state !== "ignored")
      throw new DevEnvironmentConflict("Dev environment is already removed or converted.");
    await this.assertMigrationReconciledForCutover("convert");
    const target = await this.identify();
    if (!target) {
      throw new DevEnvironmentConflict(
        "No registered Dev container was found in Docker. Start the registered container or remove the legacy Dev environment instead.",
      );
    }
    // Moving data stops the container, and conversion needs it running again: start it here
    // instead of sending the owner to Docker. The legacy service is retired by the conversion.
    // One path: conversion works on a stopped container whose data is already moved. A legacy
    // daemon that has run since the move rewrites its own records, so converting a running
    // container could never pass the migration check; the wizard stops it and moves again first.
    if (await devContainerRunning(target, this.run))
      throw new DevEnvironmentConflict(
        "The Dev container is running. Conversion needs it stopped and its data moved again first: use Move data to Host, which stops Dev after you confirm, then convert.",
      );
    const nodeProfile = request.nodeProfile ?? "scoped-user";
    const stateDir = this.input.config.stateDir;
    // The legacy service is kept from starting at all: its autostart is switched off in the
    // stopped container before the start. A refusal here leaves the container untouched.
    // An earlier conversion that never finished is undone first, or, when its saved original
    // cannot be restored, kept as it is on the owner's explicit choice.
    // The restore is always attempted first. Keeping the edited config takes effect only when
    // that attempt failed: then a worker entry the unfinished conversion left is removed before
    // anything can start it, and the saved original is kept under a dated name, not deleted.
    // When the restore works the original is back in place and the choice has nothing to act on.
    const problem = await this.restoreInterruptedConversion(target);
    if (problem && request.keepEditedSupervisorConfig !== true)
      throw new DevEnvironmentConflict(
        `${problem} Convert again choosing to keep the edited configuration, or repair it by hand.`,
      );
    if (problem) {
      await removeWorkerBlockFromStoppedContainer({
        target,
        run: this.run,
        archiveIn: this.archiveIn,
        stateDir,
      });
      await abandonLegacyAutostartRestore(stateDir);
    }
    await disableLegacyAutostart({ target, run: this.run, archiveIn: this.archiveIn, stateDir });
    try {
      await this.startContainerForConversion(target);
      const converted = await convertLegacyDevToNode({
        // Verified again once the legacy service is stopped: whatever it wrote in the moments
        // it ran after the start is caught here instead of being left behind unmigrated.
        afterLegacyServiceStopped: () => this.assertMigrationReconciledForCutover("convert"),
        supervisorWaitMs: this.options.supervisorWaitMs,
        config: this.input.config,
        stateDir: this.input.config.stateDir,
        target,
        profile: nodeProfile,
        run: this.run,
        workerPayloadDir: this.options.workerPayloadDir,
        liveRetryCount: this.options.liveRetryCount,
        liveRetryDelayMs: this.options.liveRetryDelayMs,
        onRecoveryImage: async (digest) => {
          await this.save({ recoveryImageId: digest });
        },
      });
      await this.save({
        state: "converted",
        target,
        recoveryImageId: converted.recoveryImageId,
        detail: undefined,
        migration: {
          ...this.record.migration,
          stage: "converted",
          convertedAt: new Date().toISOString(),
          nodeProfile,
          nodeBootstrapCommand: converted.nodeBootstrapCommand,
          nodeInstalledInContainer: converted.nodeInstalledInContainer,
          workerHealthVerified: converted.workerHealthVerified,
        },
      });
      // Converted: the legacy service stays switched off and the saved original is dropped.
      await clearLegacyAutostartJournal(stateDir);
    } catch (error) {
      // The container goes back to stopped, as it was, so a failed conversion never leaves a
      // legacy Dev daemon running that could take work.
      await this.run(target, ["container", "stop", "-t", "90", target.containerId]).catch(() => "");
      // Unknown counts as running: the owner must hear about a container that may be up.
      const stillRunning = await devContainerRunning(target, this.run).catch(() => true);
      // Put the supervisor config back exactly, so a Dev started later behaves as before.
      const restored = await restoreLegacyAutostart({
        target,
        run: this.run,
        archiveIn: this.archiveIn,
        stateDir,
      });
      const cause =
        error instanceof DevEnvironmentConflict
          ? error.message
          : "Container conversion did not complete. Check Docker and Node status and retry.";
      const detail = [
        cause,
        stillRunning
          ? "Vorteo started the Dev container for this conversion and could not stop it again, so it may still be running."
          : "",
        restored.ok ? "" : restored.detail,
      ]
        .filter(Boolean)
        .join(" ");
      await this.save({ detail });
      throw error instanceof DevEnvironmentConflict ? error : new DevEnvironmentConflict(detail);
    }
  }
  /** Starts a stopped container and waits for Docker to report it running. */
  private async startContainerForConversion(target: DevContainerTarget) {
    await this.run(target, ["container", "start", target.containerId]);
    for (let attempt = 0; attempt < 20; attempt += 1) {
      if (await devContainerRunning(target, this.run)) return;
      await new Promise((resolve) => setTimeout(resolve, 500));
    }
    throw new DevEnvironmentConflict(
      "Docker did not start the Dev container. Check Docker and retry conversion.",
    );
  }
  /**
   * Quits Docker Desktop once the Dev container is removed, so the owner is not left to do it.
   * Refuses while any other container is running, and for engines other than Docker Desktop.
   */
  async quitDocker(request: DevEnvironmentChange) {
    if (request.confirmQuitDocker !== true)
      throw new DevEnvironmentConflict("Confirm quitting Docker before Vorteo quits it.");
    if (this.record.state !== "removed" || !this.record.target)
      throw new DevEnvironmentConflict(
        "Docker is still needed until the legacy Dev container is removed.",
      );
    const engine = this.record.target;
    if (!(await isDockerDesktopEngine(engine, this.run)))
      throw new DevEnvironmentConflict(
        "This Docker engine is not Docker Desktop, so Vorteo left it running.",
      );
    const running = await countRunningContainers(engine, this.run);
    if (running > 0)
      throw new DevEnvironmentConflict(
        `Docker is still running ${running} other container(s), so Vorteo left it running.`,
      );
    const result = await (this.options.quitDocker ?? (() => quitDockerDesktop(engine)))();
    // Not settled is neither success nor failure: say so and let the owner look.
    await this.save({
      detail:
        result === "shutting-down"
          ? "Docker Desktop is still shutting down. Check its menu bar icon in a moment."
          : undefined,
    });
  }
  /**
   * A conversion that did not finish (a Host restart in the middle of one) leaves the Dev
   * container's supervisor config edited. It is put back only once the container is stopped,
   * and stopping is never done here: a running container is stopped only by a request that
   * carries the owner's confirmation. Returns the problem when the original cannot be restored.
   */
  private async restoreInterruptedConversion(target: DevContainerTarget): Promise<string | null> {
    const stateDir = this.input.config.stateDir;
    const journal = await readLegacyAutostartJournal(stateDir);
    if (!journal) return legacyAutostartRestoreProblem(stateDir);
    if (journal.containerId !== target.containerId) {
      // The record is about another container. If Docker no longer has it, there is nothing
      // to restore into: the record is cleared (its saved original kept) and noted.
      // Only a successful inventory that does not list the ID proves absence; a Docker error
      // proves nothing, and the record of a container that may still exist is left alone.
      const provenAbsent = await this.run(target, [
        "container",
        "ls",
        "--all",
        "--no-trunc",
        "--format",
        "{{.ID}}",
      ]).then(
        (listed) => !listed.split(/\s+/).includes(journal.containerId),
        () => false,
      );
      // Not proven gone: the restore below refuses it and records why, so the owner gets the exit.
      if (!provenAbsent) return this.restoreSavedSupervisorConfig(target);
      await abandonLegacyAutostartRestore(stateDir);
      await this.save({
        detail:
          "A record of an unfinished conversion named a Dev container that no longer exists; it was cleared.",
      });
      return null;
    }
    if (await devContainerRunning(target, this.run)) return null;
    return this.restoreSavedSupervisorConfig(target);
  }
  private async restoreSavedSupervisorConfig(target: DevContainerTarget): Promise<string | null> {
    const restored = await restoreLegacyAutostart({
      target,
      run: this.run,
      archiveIn: this.archiveIn,
      stateDir: this.input.config.stateDir,
    });
    return restored.ok ? null : restored.detail;
  }
  async apply(request: DevEnvironmentChange) {
    await this.acknowledgeKeptFromHost(request.acknowledgeKeptFromHost);
    switch (request.action) {
      case "quit-docker":
        return this.quitDocker(request);
      case "ignore":
        return this.ignore();
      case "resume":
        return this.resume();
      case "inspect-migration":
        return this.inspectMigration();
      case "migrate-data":
        return this.migrateData(request);
      case "convert-to-node":
        return this.convertToNode(request);
      case "remove":
        if (request.confirmRemoval !== true)
          throw new DevEnvironmentConflict("Confirm permanent removal of this Dev environment.");
        // Required #8: Removal is only defined from active or ignored states.
        if (this.record.state !== "active" && this.record.state !== "ignored")
          throw new DevEnvironmentConflict("Dev removal is already pending or complete.");
        // Verify, stop, verify again. The first check refuses a request that cannot succeed
        // before any agent is interrupted. The second runs against a container that can no
        // longer write, so nothing Dev wrote while shutting down is removed unmigrated.
        await this.assertMigrationReconciledForCutover("remove", {
          confirmWithoutDataMigration: request.confirmWithoutDataMigration === true,
        });
        if (await this.stopForConfirmedRequest(request))
          await this.assertMigrationReconciledForCutover("remove", {
            confirmWithoutDataMigration: request.confirmWithoutDataMigration === true,
          });
        await this.save({
          state: "removing",
          detail: undefined,
        });
        break;
      case "retry": {
        if (this.record.state !== "removing") return;
        const target = await this.identify({ allowComposeReplacement: true });
        if (target) {
          const verify = () =>
            this.assertMigrationReconciledForCutover("remove", {
              confirmWithoutDataMigration: request.confirmWithoutDataMigration === true,
            });
          await verify();
          if (await this.stopForConfirmedRequest(request)) await verify();
        }
        break;
      }
    }
    try {
      await this.remove({
        reverifyAfterStop: () =>
          this.assertMigrationReconciledForCutover("remove", {
            confirmWithoutDataMigration: request.confirmWithoutDataMigration === true,
          }),
      });
    } catch (error) {
      await this.save({
        state: "removing",
        detail:
          error instanceof DevEnvironmentConflict
            ? error.message
            : "The managed Docker environment could not be verified. Check the local Docker installation and retry.",
      });
    }
  }
}

export function createDevEnvironmentLifecycle(options: LifecycleOptions) {
  return {
    status: () => snapshot(options).status,
    async liveStatus() {
      const current = snapshot(options);
      return applyLiveMigrationStatus(current.config, current.status);
    },
    async transition(request: DevEnvironmentChange, onProgress?: ReportMigrationProgress) {
      const lock = await acquireTransitionLock(snapshot(options).config);
      try {
        const input = snapshot(options);
        if (input.status.revision !== request.revision)
          throw new DevEnvironmentConflict(
            "The Dev environment changed. Refresh before continuing.",
          );
        const enableDev =
          request.action === "resume" ||
          ((request.action === "retry" ||
            request.action === "inspect-migration" ||
            request.action === "migrate-data") &&
            input.status.state === "active");
        await options.assertIdle(enableDev);
        await new Transition(options, input, onProgress).apply(request);
      } finally {
        await lock();
      }
      // The handoff can terminate this process. All recovery records and Docker results are
      // durable and the installer lock is released before scheduling it.
      // Quitting Docker changes no topology, so it must not re-dispatch a coordinator handoff.
      if (request.action !== "quit-docker") await options.activateConfig();
      const updated = snapshot(options);
      return applyLiveMigrationStatus(updated.config, updated.status);
    },
  };
}
