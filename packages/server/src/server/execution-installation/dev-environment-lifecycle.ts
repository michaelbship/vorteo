import { createHash, randomUUID } from "node:crypto";
import { lstat, mkdir, open, rm } from "node:fs/promises";
import os from "node:os";
import { readPrivateBootstrapConfigurationBytes } from "./coordinator-bootstrap-private-configuration.js";
import path from "node:path";
import type {
  DevEnvironmentStatus,
  DevEnvironmentChange,
} from "@getpaseo/protocol/dev-environment";
import { parseInstallationConfig, type InstallationConfig } from "./config.js";
import { connectInstallationDaemon } from "./daemon.js";
import {
  devContainerRunning,
  devDockerCommand,
  identifyDevContainer,
  preserveDevLayer,
  type DevDockerCommand,
} from "./dev-environment-docker.js";
import {
  DevEnvironmentConflict,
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
import { readDevRegistryImportStatus } from "../migrations/dev-registry-import.migration.js";
import type { WithIdleDevContainerOptions } from "./dev-environment-idle.js";
import type { DirFdSessionOptions } from "./dev-migration-dirfd.js";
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
    options?: WithIdleDevContainerOptions,
  ) => Promise<void>;
  inspectResume?: (config: InstallationConfig, serverId: string) => Promise<void>;
  dockerCommand?: DevDockerCommand;
  /** Optional override for host OS home in migration tests. */
  hostOsHome?: string;
  /** Optional test hook for dir_fd helper timeout / stalling simulation. */
  dirFdOptions?: Pick<DirFdSessionOptions, "timeoutMs" | "helperScriptOverride">;
  /** Optional version-pinned worker payload directory (defaults to Host staged/built payload). */
  workerPayloadDir?: string;
  /** Optional retry tuning for live worker health verification in tests. */
  liveRetryCount?: number;
  liveRetryDelayMs?: number;
}

async function applyLiveMigrationStatus(
  config: InstallationConfig,
  status: DevEnvironmentStatus,
): Promise<DevEnvironmentStatus> {
  const migration = status.migration;
  if (!migration?.result?.registryImportPending) return status;
  const hostPaseoHome = config.deployment?.hostHome ?? config.host.startupValidation?.home;
  if (!hostPaseoHome) return status;
  const importStatus = await readDevRegistryImportStatus(hostPaseoHome);
  if (importStatus.pendingFileExists) {
    if (importStatus.receipt?.status === "failed") {
      return {
        ...status,
        migration: {
          ...migration,
          result: {
            ...migration.result,
            registryImportError: importStatus.receipt.error,
          },
        },
      };
    }
    return status;
  }
  const expectedImportId = migration.result.stagedImportId;
  if (
    importStatus.receipt?.status === "applied" &&
    importStatus.receipt.sourceDigest === migration.sourceDigest &&
    (!expectedImportId || importStatus.receipt.importId === expectedImportId)
  ) {
    return {
      ...status,
      migration: {
        ...migration,
        result: {
          ...migration.result,
          registryImportPending: false,
          registryImportError: undefined,
        },
      },
    };
  }
  if (importStatus.receipt?.status === "failed") {
    return {
      ...status,
      migration: {
        ...migration,
        result: {
          ...migration.result,
          registryImportPending: false,
          registryImportError: importStatus.receipt.error,
        },
      },
    };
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
    ...(record?.migration ? { migration: record.migration } : {}),
  };
  return { config, record, status };
}
type Snapshot = ReturnType<typeof snapshot>;

async function acquireTransitionLock(config: InstallationConfig) {
  const dir = config.deployment
    ? path.join(config.deployment.installRoot, "state")
    : config.stateDir;
  await mkdir(dir, { recursive: true, mode: 0o700 });
  const file = path.join(dir, "upgrade.lock");
  let fd;
  try {
    fd = await open(file, "wx", 0o600);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "EEXIST")
      throw new DevEnvironmentConflict(
        "An installation update or Dev environment change holds the installation lock.",
      );
    throw error;
  }
  const identity = await fd.stat();
  try {
    await fd.writeFile(JSON.stringify({ pid: process.pid, kind: "dev-environment" }) + "\n");
  } finally {
    await fd.close();
  }
  return async () => {
    const current = await lstat(file);
    if (current.ino === identity.ino && current.dev === identity.dev) await rm(file);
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

class Transition {
  private record: DevEnvironmentRecord;
  private readonly run: DevDockerCommand;
  constructor(
    private readonly options: LifecycleOptions,
    private readonly input: Snapshot,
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
  async remove() {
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
        await this.run(target, ["container", "stop", "--timeout", "90", target.containerId]);
      });
    }
    const recoveryImageId = await preserveDevLayer(target, this.run);
    await this.save({ recoveryImageId });
    // Never force a running container, delete a volume, or address something by a mutable name.
    await this.run(target, ["container", "rm", target.containerId]);
    if (await this.identify({ allowComposeReplacement: true }))
      throw new DevEnvironmentConflict(
        "Docker has not confirmed removal of the managed Dev container.",
      );
    await this.save({ state: "removed", detail: undefined });
  }
  private async resolveMigrationSource() {
    const direct = await resolveDevMigrationSource(this.input.config);
    if (direct.kind !== "unavailable") return direct;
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
      source,
      hostPaseoHome,
      dirFdOptions: this.options.dirFdOptions,
    });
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
    const source = await this.resolveMigrationSource();
    const hostPaseoHome = resolveHostPaseoHome(this.input.config);
    const backupBaseDir = this.input.config.deployment
      ? path.join(this.input.config.deployment.installRoot, "state", "dev-migrations")
      : path.join(this.input.config.stateDir, "dev-migrations");
    const hostServerId = this.input.config.public.environments.find(
      (entry) => entry.kind === "host",
    )?.serverId;
    let migrated: Awaited<ReturnType<typeof migrateLegacyDevData>> | undefined;
    const runCopy = async () => {
      migrated = await migrateLegacyDevData({
        source,
        hostPaseoHome,
        hostOsHome: this.options.hostOsHome,
        stateDir: this.input.config.stateDir,
        backupBaseDir,
        hostProjectsRoot: request.hostProjectsRoot,
        devServerId: this.record.environmentId,
        hostServerId,
        excludeConflictPaths: request.excludeConflictPaths,
        dirFdOptions: this.options.dirFdOptions,
      });
    };
    if (this.options.withIdleContainer) {
      const target = await this.identify({ allowComposeReplacement: true });
      if (target && (await devContainerRunning(target, this.run))) {
        await this.options.withIdleContainer(this.input.config, target.containerId, runCopy, {
          releaseOnSuccess: true,
          holdReason: "Migrating legacy Dev container data to Host",
        });
      } else {
        await runCopy();
      }
    } else {
      await runCopy();
    }
    if (!migrated) {
      throw new DevEnvironmentConflict("Dev data migration did not complete.");
    }
    await this.save({
      migration: {
        ...this.record.migration,
        stage: "migrated",
        sourceDigest: migrated.result.sourceDigest,
        migratedAt: new Date().toISOString(),
        backupDir: migrated.backupDir,
        receiptPath: migrated.receiptPath,
        result: migrated.result,
      },
    });
  }
  private assertSavedMigrationClean() {
    const result = this.record.migration?.result;
    if ((result?.conflictsCount ?? 0) > 0) {
      throw new DevEnvironmentConflict(
        `Migration reported ${result?.conflictsCount} file conflict(s) with existing Host files. Reconcile them and re-run migration before cutover.`,
      );
    }
    if ((result?.unreadableEntries ?? 0) > 0) {
      throw new DevEnvironmentConflict(
        `Migration reported ${result?.unreadableEntries} unreadable Dev entry(ies). Fix permissions and re-run migration before cutover.`,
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
  private async assertUnreadableEntriesCleared(currentInv: {
    unreadableEntries?: number;
    unreadablePaths?: string[];
  }) {
    const count = currentInv.unreadableEntries ?? 0;
    if (count === 0) return;
    const priorReceipt = this.record.migration?.receiptPath
      ? await readOptionalPriorReceipt(this.record.migration.receiptPath)
      : undefined;
    const excluded = new Set(priorReceipt?.excludedPaths ?? []);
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
      source,
      hostPaseoHome,
      dirFdOptions: this.options.dirFdOptions,
    });
    await this.assertUnreadableEntriesCleared(currentInv);
    const totalFiles =
      currentInv.conversations +
      currentInv.journals +
      currentInv.requests +
      currentInv.uploads +
      currentInv.creations +
      currentInv.projects +
      currentInv.schedules +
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
        "Confirm conversion before replacing the Dev environment with a Worker.",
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
    const nodeProfile = request.nodeProfile ?? "scoped-user";
    try {
      const converted = await convertLegacyDevToNode({
        config: this.input.config,
        stateDir: this.input.config.stateDir,
        target,
        profile: nodeProfile,
        run: this.run,
        workerPayloadDir: this.options.workerPayloadDir,
        liveRetryCount: this.options.liveRetryCount,
        liveRetryDelayMs: this.options.liveRetryDelayMs,
        onRecoveryImage: async (digest) => {
          await this.save({ target, recoveryImageId: digest });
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
    } catch (error) {
      const detail =
        error instanceof DevEnvironmentConflict
          ? error.message
          : "Container conversion did not complete. Check Docker and Worker status and retry.";
      await this.save({ detail });
      throw error instanceof DevEnvironmentConflict ? error : new DevEnvironmentConflict(detail);
    }
  }
  async apply(request: DevEnvironmentChange) {
    switch (request.action) {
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
        if (this.record.state !== "active" && this.record.state !== "ignored")
          throw new DevEnvironmentConflict("Dev removal is already pending or complete.");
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
          await this.assertMigrationReconciledForCutover("remove", {
            confirmWithoutDataMigration: request.confirmWithoutDataMigration === true,
          });
        }
        break;
      }
    }
    try {
      await this.remove();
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
    async transition(request: DevEnvironmentChange) {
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
        await new Transition(options, input).apply(request);
      } finally {
        await lock();
      }
      // The handoff can terminate this process. All recovery records and Docker results are
      // durable and the installer lock is released before scheduling it.
      await options.activateConfig();
      const updated = snapshot(options);
      return applyLiveMigrationStatus(updated.config, updated.status);
    },
  };
}
